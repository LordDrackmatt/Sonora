import { Capacitor, CapacitorHttp } from '@capacitor/core';
import type {
  ArtistBioMetadata,
  LyricLine,
  PodcastEpisode,
  PodcastShow,
  ReleaseType,
  Track,
} from '../types/music';

export interface SearchArtistResult {
  id: string;
  name: string;
  coverUrl: string;
  monthlyListeners: number;
  genre?: string;
}

export interface SearchAlbumResult {
  id: string;
  name: string;
  artist: string;
  coverUrl: string;
  year?: number;
  reissueYear?: number;
  recordType?: ReleaseType;
  releaseDate?: string;
}

export interface SearchPlaylistResult {
  id: string;
  name: string;
  owner: string;
  coverUrl: string;
  trackCount: number;
}

export interface RecommendedStyleGroup {
  id: string;
  label: string;
  playlists: SearchPlaylistResult[];
}

export interface ArtistReleaseHint {
  name: string;
  artistId?: string;
  genres?: string[];
  knownAlbums?: string[];
  knownTracks?: string[];
}

export interface NewReleaseItem {
  id: string;
  title: string;
  artist: string;
  coverUrl: string;
  releaseDate: string;
  year?: number;
  recordType: ReleaseType;
  styleLabel: string;
  sourceType: 'followed' | 'style';
}

export interface ImportedPlaylistPayload {
  id: string;
  spotifyId: string;
  name: string;
  description: string;
  coverUrl: string;
  spotifyOwner: string;
  source: 'spotify';
  tracks: Track[];
}

interface ItunesAlbumRow {
  collectionId?: number;
  collectionName?: string;
  artistName?: string;
  artworkUrl100?: string;
  releaseDate?: string;
  copyright?: string;
  primaryGenreName?: string;
  trackCount?: number;
}

interface VerifiedAlbumMetadata {
  year?: number;
  releaseDate?: string;
  reissueYear?: number;
  recordType?: ReleaseType;
  label?: string;
  genres?: string[];
  copyright?: string;
}

const CURRENT_MAX_YEAR = new Date().getFullYear() + 1;
const UA_HEADER =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

function isNative(): boolean {
  try {
    return Capacitor.isNativePlatform();
  } catch {
    return false;
  }
}

async function httpRequestText(
  url: string,
  options: {
    method?: 'GET' | 'POST';
    headers?: Record<string, string>;
    body?: string;
    timeoutMs?: number;
    signal?: AbortSignal;
  } = {},
): Promise<{ ok: boolean; status: number; text: string; url: string }> {
  const { method = 'GET', headers = {}, body, timeoutMs = 4500, signal } = options;

  if (isNative()) {
    if (signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }
    try {
      const reqHeaders: Record<string, string> = { ...headers };
      let dataPayload: unknown = undefined;
      if (body !== undefined) {
        if (
          reqHeaders['Content-Type']?.includes('application/json') ||
          reqHeaders['content-type']?.includes('application/json')
        ) {
          try {
            dataPayload = JSON.parse(body);
          } catch {
            dataPayload = body;
          }
        } else {
          dataPayload = body;
        }
      }
      const resp = await CapacitorHttp.request({
        url,
        method,
        headers: reqHeaders,
        data: dataPayload,
        connectTimeout: timeoutMs,
        readTimeout: timeoutMs,
        responseType: 'text',
      });
      const text =
        typeof resp.data === 'string'
          ? resp.data
          : resp.data !== null && resp.data !== undefined
            ? JSON.stringify(resp.data)
            : '';
      return {
        ok: resp.status >= 200 && resp.status < 300,
        status: resp.status,
        text,
        url: resp.url || url,
      };
    } catch {
      return { ok: false, status: 0, text: '', url };
    }
  }

  try {
    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const mergedSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
    const resp = await fetch(url, {
      method,
      headers,
      body,
      signal: mergedSignal,
    });
    const text = await resp.text();
    return {
      ok: resp.ok,
      status: resp.status,
      text,
      url: resp.url || url,
    };
  } catch (err) {
    if ((err as Error)?.name === 'AbortError' && signal?.aborted) {
      throw err;
    }
    return { ok: false, status: 0, text: '', url };
  }
}

async function fetchJsonSafe<T>(
  url: string,
  options: {
    method?: 'GET' | 'POST';
    headers?: Record<string, string>;
    body?: string;
    timeoutMs?: number;
    signal?: AbortSignal;
  } = {},
): Promise<T | null> {
  const res = await httpRequestText(url, options);
  if (!res.ok) return null;
  const trimmed = res.text.trim();
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return null;
  try {
    return JSON.parse(trimmed) as T;
  } catch {
    return null;
  }
}

async function fetchDeezerJson<T>(
  url: string,
  timeoutMs = 4000,
  signal?: AbortSignal,
): Promise<T | null> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const res = await httpRequestText(url, { timeoutMs, signal });
    if (!res.ok) return null;
    const trimmed = res.text.trim();
    if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return null;
    try {
      const parsed = JSON.parse(trimmed) as T & { error?: { code?: number; type?: string } };
      if (parsed && typeof parsed === 'object' && parsed.error) {
        if (attempt === 0 && (parsed.error.code === 4 || parsed.error.type === 'Exception')) {
          await new Promise((r) => setTimeout(r, 320));
          continue;
        }
        return null;
      }
      return parsed;
    } catch {
      if (attempt === 0) {
        await new Promise((r) => setTimeout(r, 200));
        continue;
      }
      return null;
    }
  }
  return null;
}

async function fetchItunesJson<T>(
  url: string,
  timeoutMs = 3500,
  signal?: AbortSignal,
): Promise<T | null> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const res = await httpRequestText(url, { timeoutMs, signal });
    const trimmed = res.text.trim();
    if (!res.ok || (!trimmed.startsWith('{') && !trimmed.startsWith('['))) {
      if (
        attempt === 0 &&
        (res.status === 403 || res.status === 429 || res.text.includes('Rate limit'))
      ) {
        await new Promise((r) => setTimeout(r, 350));
        continue;
      }
      return null;
    }
    try {
      return JSON.parse(trimmed) as T;
    } catch {
      if (attempt === 0) {
        await new Promise((r) => setTimeout(r, 200));
        continue;
      }
      return null;
    }
  }
  return null;
}

// =============================================================================
// Shared normalization & classification helpers
// =============================================================================

function deterministicAudioSeed(seedStr: string): { bpm: number; keyIndex: number } {
  let hash = 0;
  for (let i = 0; i < seedStr.length; i += 1) {
    hash = (hash * 31 + seedStr.charCodeAt(i)) >>> 0;
  }
  const bpmOptions = [86, 94, 102, 110, 118, 124, 128];
  return {
    bpm: bpmOptions[hash % bpmOptions.length],
    keyIndex: hash % 7,
  };
}

function sanitizeSafeId(raw: string, prefix: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 96);
  const rand = Math.random().toString(36).slice(2, 10);
  return `${prefix}_${cleaned || rand}`;
}

function parseValidYear(dateStr?: string | null): number | undefined {
  if (!dateStr) return undefined;
  const m = dateStr.match(/^(\d{4})/);
  if (!m) return undefined;
  const y = Number(m[1]);
  return y >= 1930 && y <= CURRENT_MAX_YEAR ? y : undefined;
}

function extractCopyrightYear(copyright?: string | null): number | undefined {
  if (!copyright) return undefined;
  const m =
    copyright.match(/(?:℗|\(P\)|©|\(C\))\s*(?:[a-zA-Z\s,.]*?)?(19\d{2}|20\d{2})/i) ??
    copyright.match(/\b(19\d{2}|20\d{2})\b/);
  if (!m) return undefined;
  const y = Number(m[1]);
  return y >= 1930 && y <= CURRENT_MAX_YEAR ? y : undefined;
}

function stripEditionTags(title: string): string {
  return title
    .replace(
      /\((?:[^)]*(?:deluxe|remaster|collector'?s|anniversary|expanded|special|super\s+deluxe|legacy|bonus\s+track|\d{4}\s+(?:mix|remix|remaster)|mono|stereo|edici[oó]n\s+especial)[^)]*)\)/gi,
      '',
    )
    .replace(
      /\[(?:[^\]]*(?:deluxe|remaster|collector'?s|anniversary|expanded|special|mix|remix|\d{4})[^\]]*)\]/gi,
      '',
    )
    .replace(/\s*[-–]\s*(?:remaster(?:ed)?(?:\s+\d{4})?|deluxe(?:\s+edition)?|single|ep)\s*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeMatchKey(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

function normalizeArtistKey(s: string): string {
  const primary = s.split(/,|\bfeat\.?\b|\bft\.?\b/i)[0] || s;
  return normalizeMatchKey(primary)
    .replace(/\b(?:y|and|e|et)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function artistNamesMatch(a: string, b: string): boolean {
  const na = normalizeArtistKey(a);
  const nb = normalizeArtistKey(b);
  if (!na || !nb) return false;
  if (na === nb) return true;
  if (na.startsWith('the ') && na.slice(4) === nb) return true;
  if (nb.startsWith('the ') && nb.slice(4) === na) return true;
  return false;
}

function normalizeClassificationText(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[’'`]/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function isReissueEditionTitle(title: string): boolean {
  const nt = normalizeClassificationText(title);
  return /\b(remaster(?:ed)?|deluxe|collector'?s|anniversary|expanded|special\s+edition|edicion\s+especial|\d{4}\s+mix|remix)\b/.test(
    nt,
  );
}

function isCompilationTitle(title: string, recordType?: string): boolean {
  if (recordType === 'compile') return true;
  const nt = normalizeClassificationText(title);
  const isReissue = isReissueEditionTitle(title);
  return (
    /\b(esencial|essential|grandes\s+exitos|greatest\s+hits|best\s+of|lo\s+mejor(?:\s+de)?|platinum\s+collection|gold\s+collection|antologia|anthology|coleccion|complete\s+collection|deep\s+cuts|b-?sides|rarezas|rarities|forever|discografia|box\s+set|imprescindibles|resumen|basicos|colaboraciones|grandes\s+canciones|clasicos|recopilatorio|serie\s+oro|anniversarivm|vivelo|exitos|episodio\s+[12]|vol\.?\s*[1-9]|volumen\s+(?:i|ii|iii|iv|v|\d)|fitografia|jauria\s+de\s+perros\s+verdes|coces\s+al\s+aire|ni\s+presunto\s+ni\s+confeso)\b/.test(
      nt,
    ) ||
    (!isReissue && /\b(\d{1,2}\s+anos|diez\s+anos(?:\s+de\s+rock)?|aniversario)\b/.test(nt)) ||
    /(?:^|\s)'?\d{2,4}\s*[-–]\s*'?\d{2,4}(?:\s|$)/.test(nt) ||
    /\bcanciones\s+19\d{2}\b/.test(nt) ||
    /^todo\s+\p{L}+/u.test(nt) ||
    /^(acoustic|ballads|anthems|riffs|heavy|funk|pop|epic|rock\s+n\s+roll|slightly\s+mad|1)$/.test(
      nt,
    )
  );
}

function hasLiveTrackTitles(trackTitles: string[]): boolean {
  if (trackTitles.length < 2) return false;
  let liveCount = 0;
  for (const raw of trackTitles) {
    const nt = normalizeClassificationText(raw);
    if (
      /\((?:[^)]*\b(?:live|en\s+directo|directo|en\s+vivo|ao\s+vivo|unplugged|concierto|in\s+concert)\b[^)]*)\)/.test(
        nt,
      ) ||
      /\[(?:[^\]]*\b(?:live|en\s+directo|directo|en\s+vivo|ao\s+vivo|unplugged)\b[^\]]*)\]/.test(
        nt,
      ) ||
      /\s[-–/]\s*(?:live|en\s+directo|directo|en\s+vivo|ao\s+vivo|unplugged)(?:\s|$)/.test(nt)
    ) {
      liveCount += 1;
    }
  }
  return liveCount >= Math.ceil(trackTitles.length * 0.45);
}

function isLiveTitleOrMeta(
  title: string,
  artistName?: string,
  itNames: string[] = [],
): boolean {
  const candidates = [title, ...itNames].filter(Boolean).map(normalizeClassificationText);
  const normArtist = artistName ? normalizeMatchKey(artistName) : '';

  for (const nt of candidates) {
    if (
      /\b(en\s+directo|directo|en\s+vivo|ao\s+vivo|dal\s+vivo|en\s+concierto|in\s+concert|live\s+album|bootleg|unplugged|storytellers|acoustic\s+home\s+sessions|sesiones\s+acusticas|bbc\s+sessions|peel\s+sessions|on\s+air|on\s+fire|at\s+the\s+bbc|at\s+wembley|at\s+budokan|at\s+brixton|at\s+hammersmith|at\s+fillmore|at\s+madison\s+square\s+garden|at\s+royal\s+albert\s+hall|at\s+red\s+rocks|at\s+river\s+plate|at\s+knebworth|at\s+earl'?s\s+court|at\s+leeds|at\s+reading|at\s+woodstock|at\s+glastonbury|at\s+folsom\s+prison|at\s+san\s+quentin|aloha\s+from\s+hawaii|at\s+the\s+(?:rainbow|odeon|beeb|bbc|apollo|greek|forum|palladium|roxy|marque)|wizink\s+center|palau\s+(?:sant\s+jordi|olimpic|de\s+la\s+musica)|teatro\s+arriaga|las\s+ventas|anaitasuna|gira\s+\d{4}|gira\s+de\s+los\s+mil\s+conciertos|tour\s+\d{4}|sinfonico|queen\s+budapest|queen\s+rock\s+montreal|return\s+of\s+the\s+champions|rock\s+in\s+rio|death\s+on\s+the\s+road|flight\s+666|maiden\s+england|nights\s+of\s+the\s+dead|a\s+real\s+(?:live|dead)\s+one|from\s+the\s+muddy\s+banks\s+of\s+the\s+wishkah|delicate\s+sound\s+of\s+thunder|is\s+there\s+anybody\s+out\s+there|the\s+song\s+remains\s+the\s+same|how\s+the\s+west\s+was\s+won|made\s+in\s+japan|strangers\s+in\s+the\s+night|no\s+sleep\s+'?til\s+hammersmith|tokyo\s+tapes|unleashed\s+in\s+the\s+east|waiting\s+for\s+columbus|stop\s+making\s+sense|exit\.{0,3}\s*stage\s+left|all\s+the\s+world'?s\s+a\s+stage|a\s+show\s+of\s+hands|different\s+stages|rush\s+in\s+rio|get\s+yer\s+ya[\s-]*ya'?s\s+out|koncert\s+v\s+praze|parasiempre|senda\s*'?91|el\s+ruido\s+y\s+la\s+furia|iros\s+todos\s+a\s+tomar\s+por\s+culo|otra\s+noche\s+sin\s+dormir|salud\s+y\s+rocanrol|en\s+tu\s+recto|siempre\s+hay\s+una\s+historia|hay\s+alguien\s+ahi|suave\s+es\s+la\s+noche|mi\s+tiempo\s+senorias|quedan\s+caminos\s+por\s+recorrer|levantate\s+y\s+muere|vamos\s+entrando|las\s+putas\s+mas\s+viejas\s+del\s+mundo|bienvenidos\s+al\s+temporal|vivo\.{0,3}\s*para\s+contarlo|2\s+son\s+multitud|a\s+por\s+ellos)\b/.test(
        nt,
      )
    ) {
      return true;
    }

    if (
      /\blive\s+(?:at|in|from|on|around|after|era|killers|magic|evil|babylon|shit|dead|rust|bootleg|vol\.?|volume|\d{4}|concert|tracks|sessions|wires|blows|recordings?|broadcast)\b/.test(
        nt,
      ) ||
      /[\(\[\-–:]\s*(?:live|directo|en\s+directo|en\s+vivo|ao\s+vivo|unplugged|concierto|en\s+concierto|bootleg)\b/.test(
        nt,
      ) ||
      /(?:^|\s)live(?:\s+vol\.?\s*\d+|\s+\d{4})?$/.test(nt) ||
      /^live(?:\s*[-–:/(]|$)/.test(nt)
    ) {
      return true;
    }

    if (
      (normArtist.includes('platero') && /^a\s+pelo\b/.test(nt)) ||
      (normArtist.includes('pink floyd') && /^(?:pulse|p\s*u\s*l\s*s\s*e)\b/.test(nt)) ||
      (normArtist.includes('ska p') && /\bincontrolable\b/.test(nt)) ||
      (normArtist.includes('barricada') && /^(?:latidos|mordiscos|latidos\s+y\s+mordiscos)\b/.test(nt)) ||
      (normArtist.includes('kiss') && /^alive\b/.test(nt)) ||
      (normArtist.includes('depeche mode') && /^101\b/.test(nt)) ||
      (normArtist.includes('metallica') && /^s\s*&\s*m/.test(nt)) ||
      (normArtist.includes('dire straits') && /^alchemy\b/.test(nt)) ||
      (normArtist.includes('rolling stones') && /^(?:flashpoint|stripped|love\s+you\s+live)\b/.test(nt))
    ) {
      return true;
    }
  }
  return false;
}

function classifyReleaseType(params: {
  title: string;
  artistName?: string;
  dzRecordType?: string;
  dzTrackCount?: number;
  itRows?: ItunesAlbumRow[];
  mbSecondaryTypes?: string[];
  trackTitles?: string[];
}): ReleaseType {
  const {
    title,
    artistName,
    dzRecordType,
    dzTrackCount,
    itRows = [],
    mbSecondaryTypes = [],
    trackTitles = [],
  } = params;
  const t = title || '';
  const nt = normalizeClassificationText(t);
  const itNames = itRows.map((r) => r.collectionName || '');
  const itGenres = itRows.map((r) => r.primaryGenreName || '');
  const itMaxTracks = itRows.reduce((max, r) => Math.max(max, r.trackCount || 0), 0);
  const trackCount = dzTrackCount || itMaxTracks || 0;

  const baseKey = normalizeMatchKey(stripEditionTags(t));
  const matchingItNames = itRows
    .filter((r) => {
      const col = r.collectionName || '';
      return col && normalizeMatchKey(stripEditionTags(col)) === baseKey;
    })
    .map((r) => r.collectionName || '');

  if (
    dzRecordType === 'single' ||
    /\s[-–]\s*single$/.test(nt) ||
    (trackCount > 0 && trackCount <= 3 && matchingItNames.some((n) => /\s[-–]\s*single$/i.test(n)))
  ) {
    return 'single';
  }
  if (
    dzRecordType === 'ep' ||
    /\s[-–]\s*ep$/.test(nt) ||
    /\(ep\)/.test(nt) ||
    /\bep$/.test(nt) ||
    (trackCount > 0 && trackCount <= 6 && matchingItNames.some((n) => /\s[-–]\s*ep$/i.test(n)))
  ) {
    return 'ep';
  }
  if (
    /\b(soundtrack|banda\s+sonora|b\.?s\.?o\.?|original\s+motion\s+picture|original\s+score|ost)\b/.test(
      nt,
    ) ||
    itNames.some((n) =>
      /\b(original\s+soundtrack|soundtrack|motion\s+picture|banda\s+sonora)\b/i.test(n),
    ) ||
    itGenres.some((g) => /soundtrack|banda\s+sonora/i.test(g)) ||
    mbSecondaryTypes.includes('Soundtrack')
  ) {
    return 'soundtrack';
  }
  if (
    hasLiveTrackTitles(trackTitles) ||
    mbSecondaryTypes.includes('Live') ||
    isLiveTitleOrMeta(t, artistName, itNames)
  ) {
    return 'live';
  }
  if (mbSecondaryTypes.includes('Compilation') || isCompilationTitle(t, dzRecordType)) {
    return 'compile';
  }
  if (
    /\b(remixes|remix\s+album|remixed|canciones\s+sin\s+voz)\b/.test(nt) ||
    /\((?:instrumental|karaoke)\)$/.test(nt) ||
    mbSecondaryTypes.includes('Remix')
  ) {
    return 'remix';
  }
  if (trackCount === 1 || (trackCount === 2 && dzRecordType !== 'album')) {
    return 'single';
  }
  return 'album';
}

function indexItunesRowsByAlbum(rows: ItunesAlbumRow[]): {
  exact: Map<string, ItunesAlbumRow[]>;
  base: Map<string, ItunesAlbumRow[]>;
} {
  const exact = new Map<string, ItunesAlbumRow[]>();
  const base = new Map<string, ItunesAlbumRow[]>();
  for (const row of rows) {
    if (!row.collectionName) continue;
    const ek = normalizeMatchKey(row.collectionName);
    const bk = normalizeMatchKey(stripEditionTags(row.collectionName));
    if (ek) {
      const list = exact.get(ek) ?? [];
      list.push(row);
      exact.set(ek, list);
    }
    if (bk) {
      const list = base.get(bk) ?? [];
      list.push(row);
      base.set(bk, list);
    }
  }
  return { exact, base };
}

function pickVerifiedAlbumInfo(params: {
  title: string;
  recordType?: string;
  dzReleaseDate?: string | null;
  dzLabel?: string | null;
  dzGenres?: string[];
  itRows: ItunesAlbumRow[];
  mbYear?: number | null;
}): VerifiedAlbumMetadata {
  const { title, recordType, dzReleaseDate, dzLabel, dzGenres, itRows, mbYear } = params;
  const dzYear = parseValidYear(dzReleaseDate);
  const compilation = isCompilationTitle(title, recordType);
  const reissueTitle = isReissueEditionTitle(title);

  const exactKey = normalizeMatchKey(title);
  const baseKey = normalizeMatchKey(stripEditionTags(title));
  const exactRows = itRows.filter((r) => normalizeMatchKey(r.collectionName || '') === exactKey);
  const baseRows = itRows.filter(
    (r) => normalizeMatchKey(stripEditionTags(r.collectionName || '')) === baseKey,
  );
  const candidates = baseRows.length > 0 ? baseRows : exactRows;

  let earliestItRow: ItunesAlbumRow | undefined;
  let earliestItYear: number | undefined;
  for (const r of candidates) {
    const ry = parseValidYear(r.releaseDate);
    if (!ry) continue;
    if (!earliestItYear || ry < earliestItYear) {
      earliestItYear = ry;
      earliestItRow = r;
    }
  }

  const exactItRow = exactRows[0] ?? earliestItRow;
  const earliestItCopyrightYear = extractCopyrightYear(earliestItRow?.copyright);
  const exactItCopyrightYear = extractCopyrightYear(exactItRow?.copyright);
  const itCopyrightYear = earliestItCopyrightYear ?? exactItCopyrightYear;
  const mbValid = mbYear && mbYear >= 1930 && mbYear <= CURRENT_MAX_YEAR ? mbYear : undefined;

  let verifiedYear: number | undefined;
  let verifiedDate: string | undefined;

  if (mbValid && (mbValid === earliestItYear || mbValid === dzYear || mbValid === itCopyrightYear)) {
    verifiedYear = mbValid;
  } else if (
    earliestItYear &&
    earliestItCopyrightYear &&
    earliestItYear === earliestItCopyrightYear &&
    !compilation
  ) {
    verifiedYear = earliestItYear;
  } else if (reissueTitle && earliestItYear && (!dzYear || earliestItYear < dzYear)) {
    verifiedYear = earliestItYear;
  } else if (dzYear && exactItCopyrightYear && dzYear === exactItCopyrightYear && !reissueTitle) {
    verifiedYear = dzYear;
  } else if (compilation && dzYear && earliestItYear && earliestItYear < dzYear - 2) {
    verifiedYear = mbValid ?? itCopyrightYear ?? dzYear;
  } else if (
    earliestItYear &&
    (!dzYear ||
      (dzYear >= 2005 && earliestItYear < dzYear) ||
      (dzYear === 1992 && earliestItYear > dzYear))
  ) {
    verifiedYear = mbValid ?? earliestItYear;
  } else if (mbValid) {
    verifiedYear = mbValid;
  } else {
    verifiedYear = earliestItYear ?? dzYear ?? itCopyrightYear;
  }

  if (verifiedYear) {
    const matchingItDateRow = candidates.find(
      (r) => parseValidYear(r.releaseDate) === verifiedYear && r.releaseDate,
    );
    if (matchingItDateRow?.releaseDate) {
      verifiedDate = matchingItDateRow.releaseDate.slice(0, 10);
    } else if (dzReleaseDate && parseValidYear(dzReleaseDate) === verifiedYear) {
      verifiedDate = dzReleaseDate.slice(0, 10);
    } else {
      verifiedDate = `${verifiedYear}-01-01`;
    }
  }

  const editionYear =
    extractCopyrightYear(exactItRow?.copyright) ?? parseValidYear(exactItRow?.releaseDate) ?? dzYear;
  const reissueYear =
    reissueTitle && verifiedYear && editionYear && editionYear > verifiedYear + 1
      ? editionYear
      : undefined;

  const genresSet = new Set<string>();
  for (const g of dzGenres ?? []) {
    if (g && g !== 'Catálogo' && g !== 'Música') genresSet.add(g);
  }
  const itGenre = exactItRow?.primaryGenreName || earliestItRow?.primaryGenreName;
  if (itGenre && itGenre !== 'Music' && itGenre !== 'Música') {
    genresSet.add(itGenre);
  }

  return {
    year: verifiedYear,
    releaseDate: verifiedDate,
    reissueYear,
    label: dzLabel?.trim() || undefined,
    genres: Array.from(genresSet).slice(0, 3),
    copyright: (exactItRow?.copyright || earliestItRow?.copyright)?.trim() || undefined,
  };
}

interface DeezerTrackPayload {
  id?: number;
  title?: string;
  duration?: number;
  preview?: string;
  explicit_lyrics?: boolean;
  rank?: number;
  artist?: { id?: number; name?: string; picture_big?: string; picture_medium?: string };
  album?: { id?: number; title?: string; cover_big?: string; cover_medium?: string };
}

function normalizeDeezerTrack(
  item: DeezerTrackPayload,
  fallbackAlbum?: { id?: string; title?: string; coverUrl?: string },
): Track | null {
  if (!item.title || !item.id) return null;
  const artistName = item.artist?.name || 'Artista';
  const { bpm, keyIndex } = deterministicAudioSeed(`${item.title}:${artistName}`);
  const cover =
    item.album?.cover_big ||
    item.album?.cover_medium ||
    fallbackAlbum?.coverUrl ||
    item.artist?.picture_big ||
    '/src/assets/images/cover_urban_pulse_1797270673507.jpg';

  const resolvedAlbumId = item.album?.id ? String(item.album.id) : fallbackAlbum?.id;
  const track: Track = {
    id: `dz_tr_${item.id}`,
    title: item.title.slice(0, 200),
    artist: artistName.slice(0, 200),
    album: (item.album?.title || fallbackAlbum?.title || 'Sencillo').slice(0, 200),
    durationMs: Math.min(3600000, Math.max(1000, (item.duration || 190) * 1000)),
    coverUrl: cover.slice(0, 500),
    genre: 'Catálogo',
    source: 'spotify',
    bpm,
    keyIndex,
  };
  if (resolvedAlbumId) track.albumId = resolvedAlbumId;
  if (item.preview) track.previewUrl = item.preview.slice(0, 800);
  if (item.explicit_lyrics) track.explicit = true;
  if (typeof item.rank === 'number') track.plays = item.rank * 35;
  return track;
}

// =============================================================================
// Client caches
// =============================================================================

const itunesArtistCache = new Map<string, { ts: number; rows: ItunesAlbumRow[] }>();
const wdEntityCache = new Map<
  string,
  {
    ts: number;
    data: {
      mbid?: string;
      spotifyArtistId?: string;
      esWikiTitle?: string;
      enWikiTitle?: string;
      descriptionEs?: string;
    };
  }
>();
const wdAliasCache = new Map<string, { ts: number; label: string | null }>();
const mbArtistRgCache = new Map<string, { ts: number; map: Map<string, string[]> }>();
const mbAlbumCache = new Map<string, number | null>();
const artistBioCache = new Map<string, { ts: number; data: Omit<ArtistBioMetadata, 'name'> }>();
const lyricsCache = new Map<
  string,
  { ts: number; data: { synced: boolean; lines: LyricLine[]; plainLines: string[] } }
>();
const fullTrackCache = new Map<string, { ts: number; videoIds: string[] }>();
const searchCache = new Map<
  string,
  {
    ts: number;
    data: {
      tracks: Track[];
      artists: SearchArtistResult[];
      albums: SearchAlbumResult[];
      playlists: SearchPlaylistResult[];
    };
  }
>();
const artistCatalogCache = new Map<
  string,
  {
    ts: number;
    data: {
      artist: (ArtistBioMetadata & { id?: string; coverUrl: string; monthlyListeners: number }) | null;
      tracks: Track[];
      albums: SearchAlbumResult[];
    };
  }
>();
const recommendedStylesCache: { ts: number; styles: RecommendedStyleGroup[] } = { ts: 0, styles: [] };
const newReleasesCache = new Map<string, { ts: number; items: NewReleaseItem[] }>();
const podcastDetailCache = new Map<
  string,
  { ts: number; podcast: PodcastShow; episodes: PodcastEpisode[] }
>();

// =============================================================================
// Wikidata / Wikipedia / MusicBrainz / iTunes helpers
// =============================================================================

async function getWikidataEntityForArtist(artistName: string) {
  const key = normalizeArtistKey(artistName);
  const empty: {
    mbid?: string;
    spotifyArtistId?: string;
    esWikiTitle?: string;
    enWikiTitle?: string;
    descriptionEs?: string;
  } = {};
  if (!key) return empty;
  const cached = wdEntityCache.get(key);
  if (cached && Date.now() - cached.ts < 24 * 60 * 60 * 1000) return cached.data;

  const searchJson = await fetchJsonSafe<{ search?: Array<{ id?: string }> }>(
    `https://www.wikidata.org/w/api.php?action=wbsearchentities&search=${encodeURIComponent(
      artistName,
    )}&language=es&format=json&limit=6&origin=*`,
    { timeoutMs: 2200 },
  );
  const ids = (searchJson?.search ?? []).map((x) => x.id).filter(Boolean) as string[];
  if (ids.length === 0) {
    wdEntityCache.set(key, { ts: Date.now(), data: empty });
    return empty;
  }

  const entJson = await fetchJsonSafe<{
    entities?: Record<
      string,
      {
        descriptions?: { es?: { value?: string }; en?: { value?: string } };
        sitelinks?: { eswiki?: { title?: string }; enwiki?: { title?: string } };
        claims?: {
          P434?: Array<{ mainsnak?: { datavalue?: { value?: string } } }>;
          P1902?: Array<{ mainsnak?: { datavalue?: { value?: string } } }>;
        };
      }
    >;
  }>(
    `https://www.wikidata.org/w/api.php?action=wbgetentities&ids=${ids.join(
      '|',
    )}&props=claims|sitelinks|descriptions&languages=es|en&format=json&origin=*`,
    { timeoutMs: 2200 },
  );

  for (const id of ids) {
    const ent = entJson?.entities?.[id];
    const mbid = ent?.claims?.P434?.[0]?.mainsnak?.datavalue?.value;
    const spotifyArtistId = ent?.claims?.P1902?.[0]?.mainsnak?.datavalue?.value;
    if (mbid || spotifyArtistId) {
      const result = {
        mbid,
        spotifyArtistId,
        esWikiTitle: ent?.sitelinks?.eswiki?.title,
        enWikiTitle: ent?.sitelinks?.enwiki?.title,
        descriptionEs: ent?.descriptions?.es?.value || ent?.descriptions?.en?.value,
      };
      wdEntityCache.set(key, { ts: Date.now(), data: result });
      return result;
    }
  }
  wdEntityCache.set(key, { ts: Date.now(), data: empty });
  return empty;
}

async function resolveWikidataArtistAlias(query: string): Promise<string | null> {
  const key = normalizeMatchKey(query);
  if (!key || key.length < 2) return null;
  const cached = wdAliasCache.get(key);
  if (cached && Date.now() - cached.ts < 60 * 60 * 1000) return cached.label;

  const json = await fetchJsonSafe<{
    search?: Array<{ label?: string; description?: string }>;
  }>(
    `https://www.wikidata.org/w/api.php?action=wbsearchentities&search=${encodeURIComponent(
      query,
    )}&language=es&format=json&limit=5&origin=*`,
    { timeoutMs: 1800 },
  );
  const musicHit = (json?.search ?? []).find(
    (item) =>
      item.label &&
      /\b(band|musical\s+group|rock|singer|musician|rapper|duo|grupo\s+musical|banda|cantante|musico)\b/i.test(
        normalizeClassificationText(item.description || ''),
      ),
  );
  const resolved = musicHit?.label && normalizeMatchKey(musicHit.label) !== key ? musicHit.label : null;
  wdAliasCache.set(key, { ts: Date.now(), label: resolved });
  return resolved;
}

async function getArtistBioInfoNative(
  artistName: string,
  fallbackGenres: string[] = [],
): Promise<Omit<ArtistBioMetadata, 'name'>> {
  const key = normalizeArtistKey(artistName);
  if (!key) return { genres: fallbackGenres };
  const cached = artistBioCache.get(key);
  if (cached && Date.now() - cached.ts < 24 * 60 * 60 * 1000) {
    return {
      ...cached.data,
      genres: cached.data.genres?.length ? cached.data.genres : fallbackGenres,
    };
  }

  try {
    const wd = await getWikidataEntityForArtist(artistName);
    let wikiLang: 'es' | 'en' = wd.esWikiTitle ? 'es' : 'en';
    let wikiTitle = wd.esWikiTitle || wd.enWikiTitle;

    if (!wikiTitle) {
      const sj = await fetchJsonSafe<{
        query?: { search?: Array<{ title?: string; snippet?: string }> };
      }>(
        `https://es.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(
          artistName,
        )}&format=json&srlimit=4&origin=*`,
        { timeoutMs: 1800 },
      );
      const normArt = normalizeMatchKey(artistName);
      const hit = (sj?.query?.search ?? []).find((x) => {
        const nt = normalizeMatchKey((x.title || '').replace(/\s*\([^)]*\)/g, ''));
        return (
          nt === normArt &&
          /\b(banda|grupo|cantante|musico|músico|rock|rap|pop|duo|dúo|solista|álbum|discograf)/i.test(
            `${x.title} ${x.snippet}`,
          )
        );
      });
      if (hit?.title) {
        wikiLang = 'es';
        wikiTitle = hit.title;
      }
    }

    if (wikiTitle) {
      const sum = await fetchJsonSafe<{
        extract?: string;
        description?: string;
        content_urls?: { desktop?: { page?: string } };
      }>(
        `https://${wikiLang}.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(wikiTitle)}`,
        { timeoutMs: 2000 },
      );
      if (sum?.extract) {
        const info = {
          bio: sum.extract.slice(0, 1200),
          description: wd.descriptionEs || sum.description,
          genres: fallbackGenres,
          wikiUrl: sum.content_urls?.desktop?.page,
        };
        artistBioCache.set(key, { ts: Date.now(), data: info });
        return info;
      }
    }

    const basic = { description: wd.descriptionEs, genres: fallbackGenres };
    artistBioCache.set(key, { ts: Date.now(), data: basic });
    return basic;
  } catch {
    return { genres: fallbackGenres };
  }
}

async function getArtistMbSecondaryTypes(artistName: string): Promise<Map<string, string[]>> {
  const cacheKey = normalizeArtistKey(artistName);
  const empty = new Map<string, string[]>();
  if (!cacheKey) return empty;
  const cached = mbArtistRgCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < 60 * 60 * 1000) return cached.map;

  try {
    const wd = await getWikidataEntityForArtist(artistName);
    if (!wd.mbid) {
      mbArtistRgCache.set(cacheKey, { ts: Date.now(), map: empty });
      return empty;
    }
    const mbJson = await fetchJsonSafe<{
      'release-groups'?: Array<{ title?: string; 'secondary-types'?: string[] }>;
    }>(
      `https://musicbrainz.org/ws/2/release-group?artist=${encodeURIComponent(wd.mbid)}&limit=100&fmt=json`,
      { timeoutMs: 2200 },
    );
    const out = new Map<string, string[]>();
    for (const rg of mbJson?.['release-groups'] ?? []) {
      if (!rg.title || !rg['secondary-types']?.length) continue;
      const exactK = normalizeMatchKey(rg.title);
      const baseK = normalizeMatchKey(stripEditionTags(rg.title));
      if (exactK) out.set(exactK, rg['secondary-types']);
      if (baseK && !out.has(baseK)) out.set(baseK, rg['secondary-types']);
    }
    mbArtistRgCache.set(cacheKey, { ts: Date.now(), map: out });
    return out;
  } catch {
    return empty;
  }
}

async function queryMusicBrainzFirstYear(
  albumName: string,
  artistName: string,
): Promise<number | null> {
  const baseTitle = stripEditionTags(albumName) || albumName;
  const cacheKey = `${normalizeArtistKey(artistName)}::${normalizeMatchKey(baseTitle)}`;
  if (mbAlbumCache.has(cacheKey)) return mbAlbumCache.get(cacheKey) ?? null;

  const q = artistName
    ? `releasegroup:"${baseTitle.replace(/"/g, '')}" AND artist:"${artistName.replace(/"/g, '')}"`
    : `releasegroup:"${baseTitle.replace(/"/g, '')}"`;
  const json = await fetchJsonSafe<{
    'release-groups'?: Array<{
      title?: string;
      'first-release-date'?: string;
      'artist-credit'?: Array<{ name?: string }>;
    }>;
  }>(`https://musicbrainz.org/ws/2/release-group/?query=${encodeURIComponent(q)}&fmt=json&limit=5`, {
    timeoutMs: 2200,
  });
  const groups = json?.['release-groups'] ?? [];
  const targetKey = normalizeMatchKey(baseTitle);
  const matched = groups.filter((g) => {
    const gKey = normalizeMatchKey(stripEditionTags(g.title || ''));
    const artOk =
      !artistName ||
      (g['artist-credit'] ?? []).some((ac) => ac.name && artistNamesMatch(ac.name, artistName));
    return artOk && (gKey === targetKey || gKey.includes(targetKey) || targetKey.includes(gKey));
  });
  const years = (matched.length > 0 ? matched : groups.slice(0, 1))
    .map((g) => parseValidYear(g['first-release-date']))
    .filter((y): y is number => typeof y === 'number');
  const best = years.length > 0 ? Math.min(...years) : null;
  mbAlbumCache.set(cacheKey, best);
  return best;
}

async function findSpotifyArtistIdViaMusicBrainz(artistName: string): Promise<string | null> {
  const sj = await fetchJsonSafe<{ artists?: Array<{ id?: string; name?: string }> }>(
    `https://musicbrainz.org/ws/2/artist/?query=${encodeURIComponent(
      `artist:"${artistName.replace(/"/g, '')}"`,
    )}&fmt=json&limit=3`,
    { timeoutMs: 2200 },
  );
  const picked =
    (sj?.artists ?? []).find((a) => a.name && artistNamesMatch(a.name, artistName)) ??
    sj?.artists?.[0];
  if (!picked?.id) return null;
  const relJson = await fetchJsonSafe<{
    relations?: Array<{ url?: { resource?: string } }>;
  }>(`https://musicbrainz.org/ws/2/artist/${picked.id}?inc=url-rels&fmt=json`, {
    timeoutMs: 2200,
  });
  for (const rel of relJson?.relations ?? []) {
    const m = rel.url?.resource?.match(/open\.spotify\.com\/artist\/([a-zA-Z0-9]{10,40})/);
    if (m?.[1]) return m[1];
  }
  return null;
}

async function getItunesArtistAlbums(artistName: string): Promise<ItunesAlbumRow[]> {
  const key = normalizeArtistKey(artistName);
  if (!key) return [];
  const cached = itunesArtistCache.get(key);
  if (cached && Date.now() - cached.ts < 30 * 60 * 1000) return cached.rows;

  const searchJson = await fetchItunesJson<{
    results?: Array<{ artistId?: number; artistName?: string }>;
  }>(
    `https://itunes.apple.com/search?term=${encodeURIComponent(
      artistName,
    )}&media=music&entity=musicArtist&country=ES&limit=6`,
    3000,
  );
  const candidates = searchJson?.results ?? [];
  const picked =
    candidates.find((c) => c.artistName && artistNamesMatch(c.artistName, artistName)) ??
    candidates[0];
  if (!picked?.artistId) return [];

  const lookupJson = await fetchItunesJson<{
    results?: Array<ItunesAlbumRow & { wrapperType?: string }>;
  }>(
    `https://itunes.apple.com/lookup?id=${picked.artistId}&entity=album&country=ES&limit=200`,
    3500,
  );
  if (!lookupJson) return [];
  const rows = (lookupJson.results ?? []).filter(
    (r) => r.wrapperType === 'collection' && r.collectionName,
  );
  itunesArtistCache.set(key, { ts: Date.now(), rows });
  return rows;
}

async function searchItunesAlbumCandidates(
  albumName: string,
  artistName: string,
): Promise<ItunesAlbumRow[]> {
  const baseTitle = stripEditionTags(albumName) || albumName;
  const query = artistName ? `${baseTitle} ${artistName}` : baseTitle;
  const json = await fetchItunesJson<{ results?: ItunesAlbumRow[] }>(
    `https://itunes.apple.com/search?term=${encodeURIComponent(
      query,
    )}&media=music&entity=album&country=ES&limit=12`,
    2500,
  );
  const rows = json?.results ?? [];
  if (!artistName) return rows;
  return rows.filter((r) => r.artistName && artistNamesMatch(r.artistName, artistName));
}

// =============================================================================
// Spotify Embed helpers (require native CapacitorHttp because open.spotify.com blocks browser CORS)
// =============================================================================

async function resolveShortSpotifyUrl(input: string): Promise<string> {
  const shortMatches = Array.from(
    input.matchAll(/https?:\/\/(?:spotify\.link|spoti\.fi|spotify\.app\.link)\/[a-zA-Z0-9_-]+/g),
  );
  if (shortMatches.length === 0) return input;
  let expanded = input;
  for (const m of shortMatches.slice(0, 5)) {
    const res = await httpRequestText(m[0], {
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; SonoraMusicPlayer/1.0)' },
      timeoutMs: 3500,
    });
    if (res.url && res.url.includes('open.spotify.com/')) {
      expanded += `\n${res.url}`;
    } else {
      const htmlMatch = res.text.match(/https:\/\/open\.spotify\.com\/[a-zA-Z0-9/_-]+/);
      if (htmlMatch?.[0]) expanded += `\n${htmlMatch[0]}`;
    }
  }
  return expanded;
}

async function fetchPublicEmbedPlaylist(
  playlistId: string,
): Promise<ImportedPlaylistPayload | null> {
  if (!/^[a-zA-Z0-9]{10,40}$/.test(playlistId)) return null;
  const res = await httpRequestText(
    `https://open.spotify.com/embed/playlist/${encodeURIComponent(playlistId)}`,
    {
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; SonoraMusicPlayer/1.0)' },
      timeoutMs: 4500,
    },
  );
  if (!res.ok) return null;
  const match = res.text.match(
    /<script id="__NEXT_DATA__" type="application\/json">([\s\S]*?)<\/script>/,
  );
  if (!match?.[1]) return null;
  try {
    const parsed = JSON.parse(match[1]) as {
      props?: {
        pageProps?: {
          state?: {
            data?: {
              entity?: {
                name?: string;
                subtitle?: string;
                coverArt?: { sources?: Array<{ url?: string }> };
                trackList?: Array<{
                  uid?: string;
                  uri?: string;
                  title?: string;
                  subtitle?: string;
                  duration?: number;
                  audioPreview?: { url?: string };
                }>;
              };
            };
          };
        };
      };
    };
    const entity = parsed.props?.pageProps?.state?.data?.entity;
    if (!entity?.name) return null;
    const cover =
      entity.coverArt?.sources?.[0]?.url ||
      '/src/assets/images/cover_urban_pulse_1797270673507.jpg';

    const tracks: Track[] = [];
    for (const item of entity.trackList ?? []) {
      if (!item.title) continue;
      const uriPart = item.uri?.split(':').pop() || item.uid || `${tracks.length}`;
      const artist = item.subtitle || 'Artista de Spotify';
      const { bpm, keyIndex } = deterministicAudioSeed(`${item.title}:${artist}`);
      const tr: Track = {
        id: sanitizeSafeId(uriPart, 'sp_tr'),
        title: item.title.slice(0, 200),
        artist: artist.slice(0, 200),
        album: entity.name.slice(0, 200),
        durationMs: Math.min(3600000, Math.max(1000, item.duration ?? 190000)),
        coverUrl: cover.slice(0, 500),
        genre: 'Spotify',
        source: 'spotify',
        bpm,
        keyIndex,
      };
      if (item.audioPreview?.url) tr.previewUrl = item.audioPreview.url.slice(0, 500);
      if (item.uri) tr.spotifyUri = item.uri.slice(0, 200);
      tracks.push(tr);
    }

    return {
      id: sanitizeSafeId(playlistId, 'sp_pl'),
      spotifyId: playlistId,
      name: entity.name.slice(0, 140),
      description: (entity.subtitle || 'Lista importada de Spotify').slice(0, 500),
      coverUrl: cover.slice(0, 500),
      spotifyOwner: (entity.subtitle || 'Spotify').slice(0, 120),
      source: 'spotify',
      tracks,
    };
  } catch {
    return null;
  }
}

const SPOTIFY_PATHFINDER_PLAYLIST_HASH =
  'b39f62e9b566aa849b1780927de1450f47e02c54abf1e66e513f96e849591e41';

interface SpotifyPathfinderPlaylistResponse {
  data?: {
    playlistV2?: {
      name?: string;
      description?: string;
      ownerV2?: { data?: { name?: string } };
      images?: { items?: Array<{ sources?: Array<{ url?: string; width?: number }> }> };
      content?: {
        totalCount?: number;
        items?: Array<{
          itemV2?: {
            data?: {
              __typename?: string;
              uri?: string;
              name?: string;
              trackDuration?: { totalMilliseconds?: number };
              albumOfTrack?: {
                name?: string;
                coverArt?: { sources?: Array<{ url?: string; width?: number }> };
              };
              artists?: { items?: Array<{ profile?: { name?: string } }> };
            };
          };
        }>;
      };
    };
  };
}

async function fetchFullSpotifyPlaylist(
  playlistId: string,
): Promise<ImportedPlaylistPayload | null> {
  if (!/^[a-zA-Z0-9]{10,40}$/.test(playlistId)) return null;
  const token = await getSpotifyAnonymousTokenNative();
  if (token) {
    try {
      const fetchPage = async (offset: number): Promise<SpotifyPathfinderPlaylistResponse | null> => {
        const res = await httpRequestText('https://api-partner.spotify.com/pathfinder/v1/query', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
            'app-platform': 'WebPlayer',
            'User-Agent': UA_HEADER,
          },
          body: JSON.stringify({
            variables: { uri: `spotify:playlist:${playlistId}`, offset, limit: 100 },
            operationName: 'fetchPlaylist',
            extensions: {
              persistedQuery: {
                version: 1,
                sha256Hash: SPOTIFY_PATHFINDER_PLAYLIST_HASH,
              },
            },
          }),
          timeoutMs: 6500,
        });
        if (!res.ok || !res.text) return null;
        return JSON.parse(res.text) as SpotifyPathfinderPlaylistResponse;
      };

      const first = await fetchPage(0);
      const pl = first?.data?.playlistV2;
      if (pl?.name && pl.content) {
        const total = Math.min(2000, Math.max(0, Number(pl.content.totalCount || 0)));
        const allItems = [...(pl.content.items ?? [])];
        const offsets: number[] = [];
        for (let off = 100; off < total; off += 100) {
          offsets.push(off);
        }
        for (let i = 0; i < offsets.length; i += 4) {
          const pages = await Promise.all(offsets.slice(i, i + 4).map((o) => fetchPage(o)));
          for (const p of pages) {
            const items = p?.data?.playlistV2?.content?.items;
            if (Array.isArray(items)) allItems.push(...items);
          }
        }

        const plCover =
          pl.images?.items?.[0]?.sources?.[0]?.url ||
          '/src/assets/images/cover_urban_pulse_1797270673507.jpg';
        const seenIds = new Set<string>();
        const tracks: Track[] = [];
        allItems.forEach((entry, idx) => {
          const d = entry?.itemV2?.data;
          if (!d?.name) return;
          if (d.__typename && d.__typename !== 'Track') return;
          const artistNames = (d.artists?.items ?? [])
            .map((a) => a.profile?.name?.trim() || '')
            .filter(Boolean);
          const artist = artistNames.join(', ') || 'Artista de Spotify';
          const albumName = d.albumOfTrack?.name?.trim() || pl.name || 'Spotify';
          const coverSources = d.albumOfTrack?.coverArt?.sources ?? [];
          const bestCover =
            coverSources.find((s) => (s.width || 0) >= 300 && s.url)?.url ||
            coverSources[0]?.url ||
            plCover;
          const uriPart = d.uri?.split(':').pop() || `${playlistId}_${idx}`;
          let safeTrackId = sanitizeSafeId(uriPart, 'sp_tr');
          if (seenIds.has(safeTrackId)) {
            safeTrackId = sanitizeSafeId(`${uriPart}_${idx}`, 'sp_tr');
          }
          seenIds.add(safeTrackId);
          const { bpm, keyIndex } = deterministicAudioSeed(`${d.name}:${artist}`);
          const tr: Track = {
            id: safeTrackId,
            title: d.name.slice(0, 200),
            artist: artist.slice(0, 200),
            album: albumName.slice(0, 200),
            durationMs: Math.min(3600000, Math.max(1000, d.trackDuration?.totalMilliseconds ?? 190000)),
            coverUrl: bestCover.slice(0, 500),
            genre: 'Spotify',
            source: 'spotify',
            bpm,
            keyIndex,
          };
          if (d.uri) tr.spotifyUri = d.uri.slice(0, 200);
          tracks.push(tr);
        });

        if (tracks.length > 0) {
          const owner = pl.ownerV2?.data?.name?.trim() || 'Spotify';
          return {
            id: sanitizeSafeId(playlistId, 'sp_pl'),
            spotifyId: playlistId,
            name: pl.name.slice(0, 140),
            description: (pl.description || `Lista importada de Spotify (${tracks.length} canciones)`).slice(0, 500),
            coverUrl: plCover.slice(0, 500),
            spotifyOwner: owner.slice(0, 120),
            source: 'spotify',
            tracks,
          };
        }
      }
    } catch {
      // Fall back to embed HTML
    }
  }
  return fetchPublicEmbedPlaylist(playlistId);
}

let cachedSpotifyAnonToken: { token: string; ts: number } | null = null;

async function getSpotifyAnonymousTokenNative(): Promise<string | null> {
  if (cachedSpotifyAnonToken && Date.now() - cachedSpotifyAnonToken.ts < 20 * 60 * 1000) {
    return cachedSpotifyAnonToken.token;
  }
  try {
    const res = await httpRequestText(
      'https://open.spotify.com/embed/playlist/37i9dQZF1DXcBWIGoYBM5M',
      {
        headers: { 'User-Agent': UA_HEADER, 'Accept-Language': 'es-ES,es;q=0.9' },
        timeoutMs: 4500,
      },
    );
    if (!res.ok || !res.text) return null;
    const match = res.text.match(
      /<script id="__NEXT_DATA__" type="application\/json">([\s\S]*?)<\/script>/,
    );
    if (!match?.[1]) return null;
    const parsed = JSON.parse(match[1]) as {
      props?: {
        pageProps?: {
          state?: {
            settings?: {
              session?: { accessToken?: string };
            };
          };
        };
      };
    };
    const token = parsed.props?.pageProps?.state?.settings?.session?.accessToken;
    if (token && token.length > 20) {
      cachedSpotifyAnonToken = { token, ts: Date.now() };
      return token;
    }
    return null;
  } catch {
    return null;
  }
}

async function fetchPublicProfilePlaylists(username: string): Promise<string[]> {
  if (!/^[a-zA-Z0-9._-]{1,120}$/.test(username)) return [];
  const ids = new Set<string>();

  // Primary: anonymous embed access token -> Spotify public user playlists endpoint
  const anonToken = await getSpotifyAnonymousTokenNative();
  if (anonToken) {
    try {
      const apiRes = await httpRequestText(
        `https://api.spotify.com/v1/users/${encodeURIComponent(username)}/playlists?limit=50`,
        {
          headers: {
            Authorization: `Bearer ${anonToken}`,
            'User-Agent': UA_HEADER,
          },
          timeoutMs: 5000,
        },
      );
      if (apiRes.ok && apiRes.text) {
        const data = JSON.parse(apiRes.text) as {
          items?: Array<{ id?: string; public?: boolean }>;
        };
        for (const item of data.items ?? []) {
          if (item?.id && /^[a-zA-Z0-9]{10,40}$/.test(item.id) && item.public !== false) {
            ids.add(item.id);
          }
          if (ids.size >= 50) break;
        }
        if (ids.size > 0) return Array.from(ids);
      }
    } catch {
      // Fall through to HTML scrape fallback
    }
  }

  // Fallback: scrape public profile HTML if available
  const res = await httpRequestText(`https://open.spotify.com/user/${encodeURIComponent(username)}`, {
    headers: { 'User-Agent': UA_HEADER, 'Accept-Language': 'es-ES,es;q=0.9' },
    timeoutMs: 4000,
  });
  if (!res.ok) return [];
  for (const m of res.text.matchAll(
    /open\.spotify\.com\/playlist\/([a-zA-Z0-9]{10,40})|spotify:playlist:([a-zA-Z0-9]{10,40})/g,
  )) {
    const id = m[1] || m[2];
    if (id) ids.add(id);
    if (ids.size >= 50) break;
  }
  return Array.from(ids);
}

async function fetchSpotifyEmbedArtist(spotifyArtistId: string) {
  if (!/^[a-zA-Z0-9]{10,40}$/.test(spotifyArtistId)) return null;
  const res = await httpRequestText(
    `https://open.spotify.com/embed/artist/${encodeURIComponent(spotifyArtistId)}`,
    { headers: { 'User-Agent': 'Mozilla/5.0 (compatible; SonoraMusicPlayer/1.0)' }, timeoutMs: 3500 },
  );
  if (!res.ok) return null;
  const match = res.text.match(
    /<script id="__NEXT_DATA__" type="application\/json">([\s\S]*?)<\/script>/,
  );
  if (!match?.[1]) return null;
  try {
    const parsed = JSON.parse(match[1]) as {
      props?: {
        pageProps?: {
          state?: {
            data?: {
              entity?: {
                name?: string;
                coverArt?: { sources?: Array<{ url?: string }> };
                trackList?: Array<{
                  uid?: string;
                  uri?: string;
                  title?: string;
                  subtitle?: string;
                  duration?: number;
                  audioPreview?: { url?: string };
                }>;
              };
            };
          };
        };
      };
    };
    const entity = parsed.props?.pageProps?.state?.data?.entity;
    if (!entity?.name) return null;
    const cover =
      entity.coverArt?.sources?.[0]?.url ||
      '/src/assets/images/cover_midnight_synth_1797270672135.jpg';
    const tracks: Track[] = [];
    for (const item of entity.trackList ?? []) {
      if (!item.title) continue;
      const uriPart = item.uri?.split(':').pop() || item.uid || `${tracks.length}`;
      const trArtist = item.subtitle || entity.name;
      const { bpm, keyIndex } = deterministicAudioSeed(`${item.title}:${trArtist}`);
      const track: Track = {
        id: sanitizeSafeId(uriPart, 'sp_tr'),
        title: item.title.slice(0, 200),
        artist: trArtist.slice(0, 200),
        album: entity.name.slice(0, 200),
        durationMs: Math.min(3600000, Math.max(1000, item.duration ?? 190000)),
        coverUrl: cover.slice(0, 500),
        genre: 'Spotify',
        source: 'spotify',
        bpm,
        keyIndex,
      };
      if (item.audioPreview?.url) track.previewUrl = item.audioPreview.url.slice(0, 500);
      if (item.uri) track.spotifyUri = item.uri.slice(0, 200);
      tracks.push(track);
    }
    return {
      artist: {
        id: `sp_ar_${spotifyArtistId}`,
        name: entity.name,
        coverUrl: cover,
        monthlyListeners: 45000,
      },
      tracks,
      albums: [] as SearchAlbumResult[],
    };
  } catch {
    return null;
  }
}

async function fetchSpotifyEmbedAlbum(spotifyAlbumId: string) {
  if (!/^[a-zA-Z0-9]{10,40}$/.test(spotifyAlbumId)) return null;
  const res = await httpRequestText(
    `https://open.spotify.com/embed/album/${encodeURIComponent(spotifyAlbumId)}`,
    { headers: { 'User-Agent': 'Mozilla/5.0 (compatible; SonoraMusicPlayer/1.0)' }, timeoutMs: 3500 },
  );
  if (!res.ok) return null;
  const match = res.text.match(
    /<script id="__NEXT_DATA__" type="application\/json">([\s\S]*?)<\/script>/,
  );
  if (!match?.[1]) return null;
  try {
    const parsed = JSON.parse(match[1]) as {
      props?: {
        pageProps?: {
          state?: {
            data?: {
              entity?: {
                name?: string;
                subtitle?: string;
                releaseDate?: { isoString?: string };
                coverArt?: { sources?: Array<{ url?: string }> };
                trackList?: Array<{
                  uid?: string;
                  uri?: string;
                  title?: string;
                  subtitle?: string;
                  duration?: number;
                  audioPreview?: { url?: string };
                }>;
              };
            };
          };
        };
      };
    };
    const entity = parsed.props?.pageProps?.state?.data?.entity;
    if (!entity?.name) return null;
    const cover =
      entity.coverArt?.sources?.[0]?.url ||
      '/src/assets/images/cover_solar_chill_1797270672355.jpg';
    const albumArtist = entity.subtitle || entity.trackList?.[0]?.subtitle || 'Artista';
    const releaseDate = entity.releaseDate?.isoString?.slice(0, 10);
    const year = releaseDate ? Number(releaseDate.slice(0, 4)) : undefined;
    const tracks: Track[] = [];
    for (const item of entity.trackList ?? []) {
      if (!item.title) continue;
      const uriPart = item.uri?.split(':').pop() || item.uid || `${tracks.length}`;
      const trArtist = item.subtitle || albumArtist;
      const { bpm, keyIndex } = deterministicAudioSeed(`${item.title}:${trArtist}`);
      const track: Track = {
        id: sanitizeSafeId(uriPart, 'sp_tr'),
        title: item.title.slice(0, 200),
        artist: trArtist.slice(0, 200),
        album: entity.name.slice(0, 200),
        albumId: `sp_al_${spotifyAlbumId}`,
        durationMs: Math.min(3600000, Math.max(1000, item.duration ?? 190000)),
        coverUrl: cover.slice(0, 500),
        genre: 'Spotify',
        source: 'spotify',
        bpm,
        keyIndex,
      };
      if (year && !Number.isNaN(year)) track.year = year;
      if (item.audioPreview?.url) track.previewUrl = item.audioPreview.url.slice(0, 500);
      if (item.uri) track.spotifyUri = item.uri.slice(0, 200);
      tracks.push(track);
    }
    return {
      album: {
        id: `sp_al_${spotifyAlbumId}`,
        name: entity.name,
        artist: albumArtist,
        coverUrl: cover,
        year: year && !Number.isNaN(year) ? year : undefined,
        releaseDate,
        recordType: classifyReleaseType({
          title: entity.name,
          artistName: albumArtist,
          dzTrackCount: tracks.length,
        }),
      },
      tracks,
    };
  } catch {
    return null;
  }
}

async function fetchSpotifyEmbedTrack(spotifyTrackId: string): Promise<Track | null> {
  if (!/^[a-zA-Z0-9]{10,40}$/.test(spotifyTrackId)) return null;
  const res = await httpRequestText(
    `https://open.spotify.com/embed/track/${encodeURIComponent(spotifyTrackId)}`,
    { headers: { 'User-Agent': 'Mozilla/5.0 (compatible; SonoraMusicPlayer/1.0)' }, timeoutMs: 3500 },
  );
  if (!res.ok) return null;
  const match = res.text.match(
    /<script id="__NEXT_DATA__" type="application\/json">([\s\S]*?)<\/script>/,
  );
  if (!match?.[1]) return null;
  try {
    const parsed = JSON.parse(match[1]) as {
      props?: {
        pageProps?: {
          state?: {
            data?: {
              entity?: {
                name?: string;
                title?: string;
                subtitle?: string;
                duration?: number;
                uri?: string;
                coverArt?: { sources?: Array<{ url?: string }> };
                audioPreview?: { url?: string };
              };
            };
          };
        };
      };
    };
    const entity = parsed.props?.pageProps?.state?.data?.entity;
    const title = entity?.title || entity?.name;
    if (!title) return null;
    const artist = entity?.subtitle || 'Artista';
    const cover =
      entity?.coverArt?.sources?.[0]?.url ||
      '/src/assets/images/cover_midnight_synth_1797270672135.jpg';
    const { bpm, keyIndex } = deterministicAudioSeed(`${title}:${artist}`);
    const tr: Track = {
      id: sanitizeSafeId(spotifyTrackId, 'sp_tr'),
      title: title.slice(0, 200),
      artist: artist.slice(0, 200),
      album: title.slice(0, 200),
      durationMs: Math.min(3600000, Math.max(1000, entity?.duration ?? 195000)),
      coverUrl: cover.slice(0, 500),
      genre: 'Spotify',
      source: 'spotify',
      bpm,
      keyIndex,
    };
    if (entity?.audioPreview?.url) tr.previewUrl = entity.audioPreview.url.slice(0, 500);
    if (entity?.uri) tr.spotifyUri = entity.uri.slice(0, 200);
    return tr;
  } catch {
    return null;
  }
}

// =============================================================================
// YouTube Music & YouTube helpers (full-length playback & indie discovery)
// =============================================================================

function cleanLyricsTrackTitle(title: string): string {
  return stripEditionTags(title)
    .replace(/^\s*(?:\.{2,}|…+)\s*/, '')
    .replace(
      /\((?:[^)]*(?:live|directo|en\s+directo|en\s+vivo|ao\s+vivo|feat\.?|ft\.?|version|versi[oó]n|acoustic|ac[uú]stico|radio\s+edit)[^)]*)\)/gi,
      '',
    )
    .replace(/\[(?:[^\]]*(?:live|directo|en\s+vivo|feat\.?|ft\.?|version|versi[oó]n|remaster(?:ed|izado|izada)?|acoustic|ac[uú]stico|radio\s+edit)[^\]]*)\]/gi, '')
    .replace(/\s*[-–—]\s*(?:(?:19|20)\d{2}\s+)?(?:live|en\s+directo|directo|en\s+vivo|remaster(?:ed)?|single|acoustic|radio\s+edit|album\s+version|original\s+mix).*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseDurationTextToSec(text?: string): number | undefined {
  if (!text) return undefined;
  const clean = text.trim();
  if (!/^\d+(?::\d{2}){1,2}$/.test(clean)) return undefined;
  const parts = clean.split(':').map((n) => Number(n));
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return undefined;
}

function parseYtmDurationMs(raw?: string): number {
  const sec = parseDurationTextToSec(raw);
  return sec ? sec * 1000 : 200000;
}

function decodeXmlEntities(raw: string): string {
  return raw
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, n) => String.fromCharCode(Number(n)))
    .trim();
}

async function postYtmJson(
  endpoint: 'search' | 'browse',
  payload: Record<string, unknown>,
  timeoutMs = 3800,
) {
  return fetchJsonSafe<Record<string, unknown>>(
    `https://music.youtube.com/youtubei/v1/${endpoint}?prettyPrint=false`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': UA_HEADER,
        Origin: 'https://music.youtube.com',
      },
      body: JSON.stringify({
        context: {
          client: {
            clientName: 'WEB_REMIX',
            clientVersion: '1.20241118.01.00',
            hl: 'es',
            gl: 'ES',
          },
        },
        ...payload,
      }),
      timeoutMs,
    },
  );
}

async function isYouTubeEmbedPlayable(videoId: string): Promise<boolean> {
  if (!/^[a-zA-Z0-9_-]{11}$/.test(videoId)) return false;
  try {
    const res = await httpRequestText(`https://www.youtube.com/embed/${encodeURIComponent(videoId)}`, {
      headers: {
        'User-Agent': UA_HEADER,
        'Accept-Language': 'es-ES,es;q=0.9',
        Referer: 'https://www.google.com/',
      },
      timeoutMs: 2500,
    });
    if (!res.ok) return false;
    const html = res.text;
    if (
      html.includes('Playback on other websites has been disabled') ||
      html.includes('Video unavailable')
    ) {
      return false;
    }
    const idx = html.indexOf('ytcfg.set({');
    if (idx !== -1) {
      let depth = 0;
      const start = idx + 10;
      let end = start;
      for (let i = start; i < html.length; i += 1) {
        if (html[i] === '{') depth += 1;
        else if (html[i] === '}') {
          depth -= 1;
          if (depth === 0) {
            end = i + 1;
            break;
          }
        }
      }
      if (end > start) {
        const cfg = JSON.parse(html.slice(start, end)) as {
          PLAYER_VARS?: { embedded_player_response?: string };
        };
        const eprRaw = cfg.PLAYER_VARS?.embedded_player_response;
        if (eprRaw) {
          const epr = JSON.parse(eprRaw) as {
            previewPlayabilityStatus?: { status?: string; playableInEmbed?: boolean };
          };
          const status = epr.previewPlayabilityStatus?.status;
          const playableInEmbed = epr.previewPlayabilityStatus?.playableInEmbed;
          if (playableInEmbed === false) return false;
          if (status) return status === 'OK';
        }
      }
    }
    const oe = await httpRequestText(
      `https://www.youtube.com/oembed?url=${encodeURIComponent(
        `https://www.youtube.com/watch?v=${videoId}`,
      )}&format=json`,
      { timeoutMs: 2000 },
    );
    return oe.ok;
  } catch {
    return false;
  }
}

const GENERIC_ALBUM_NAMES = new Set([
  '',
  'spotify',
  'mis favoritos',
  'biblioteca importada',
  'importada',
  'lista importada',
  'sencillo',
  'single',
  'unknown',
  'desconocido',
]);

function cleanExpectedAlbumNative(rawAlbum?: string): string {
  if (!rawAlbum) return '';
  const cleaned = cleanLyricsTrackTitle(rawAlbum) || rawAlbum;
  const norm = normalizeMatchKey(cleaned);
  if (!norm || GENERIC_ALBUM_NAMES.has(norm) || norm.length < 2) return '';
  return cleaned.trim();
}

export async function resolveFullTrackNative(
  rawTitle: string,
  rawArtist: string,
  durationSecRaw = 0,
  rawAlbum = '',
  forceRefresh = false,
): Promise<string[]> {
  if (!rawTitle.trim()) return [];
  const expectedDuration = Number.isFinite(durationSecRaw) && durationSecRaw > 35 ? durationSecRaw : 0;
  const cleanRawTitle = rawTitle.replace(/[\u00a0\u2000-\u200b]+/g, ' ').trim();
  const cleanRawArtist = rawArtist.replace(/[\u00a0\u2000-\u200b]+/g, ' ').trim();
  const cleanRawAlbum = rawAlbum.replace(/[\u00a0\u2000-\u200b]+/g, ' ').trim();

  const allArtists = cleanRawArtist
    .split(/,|\bfeat\.?\b|\bft\.?\b|\s&\s|\s;\s|\s×\s|\sx\s/i)
    .map((s) => s.trim())
    .filter((s) => s.length >= 2);
  const primaryArtist = allArtists[0] || cleanRawArtist;
  const allArtistNorms = allArtists.map((a) => normalizeMatchKey(a)).filter((a) => a.length >= 2);
  const cleanTitle = cleanLyricsTrackTitle(cleanRawTitle) || cleanRawTitle;
  const cleanAlbum = cleanExpectedAlbumNative(cleanRawAlbum);
  const targetAlbumNorm = normalizeMatchKey(cleanAlbum);
  const normWantRaw = normalizeClassificationText(`${cleanRawTitle} ${cleanRawAlbum}`);
  const normWantContext = normalizeClassificationText(`${cleanRawTitle} ${cleanRawArtist} ${cleanRawAlbum}`);
  const wantLive = /\b(live|directo|en\s+directo|en\s+vivo|ao\s+vivo|dal\s+vivo|concierto|en\s+concierto|in\s+concert|concert|unplugged|mtv\s+unplugged|tiny\s+desk|bootleg|acustico|acustica|acoustic|sesion|sesiones|session|sessions|kexp|bbc\s+sessions?)\b/i.test(
    normWantRaw,
  );
  const isClassicalOrEnsemble =
    /\b(wind\s+ensemble|concert\s+band|brass\s+band|military\s+band|symphony|symphonic|orchestra|orchestral|philharmonic|philharmonia|chamber\s+ensemble|chamber\s+orchestra|string\s+quartet|piano\s+trio|brass\s+quintet|woodwind\s+quintet|choir|chorus|choral|opera|oratorio|cantata|requiem|concerto|sonata|toccata|interlude|overture|symphony\s+no|op\s+\d+|bwv\s+\d+|mvt\s+\d+|mov\s+\d+)\b/i.test(
      normWantContext,
    ) || /:\s*(?:[ivx]{1,4}|\d{1,2})\.\s+[a-z]/i.test(cleanRawTitle);

  const normalizeMovementText = (raw: string): string => {
    const romanMap: Record<string, string> = {
      i: '1',
      ii: '2',
      iii: '3',
      iv: '4',
      v: '5',
      vi: '6',
      vii: '7',
      viii: '8',
      ix: '9',
      x: '10',
    };
    return raw
      .replace(/[\u00a0\u2000-\u200b]+/g, ' ')
      .replace(/(?:^|[:\-–—(,\s])(x|ix|viii|vii|vi|iv|iii|ii|v|i)\.\s+/gi, (match, rom: string) => {
        const num = romanMap[rom.toLowerCase()];
        return num ? match.replace(new RegExp(`${rom}\\.`, 'i'), `${num}.`) : match;
      });
  };

  const cacheKey = `${normalizeMatchKey(cleanTitle)}::${normalizeArtistKey(primaryArtist)}::${targetAlbumNorm}::${
    expectedDuration > 0 ? Math.round(expectedDuration / 10) : 0
  }::${wantLive ? 'live' : 'studio'}`;

  if (!forceRefresh) {
    const cached = fullTrackCache.get(cacheKey);
    if (cached && cached.videoIds.length > 0) {
      return cached.videoIds;
    }
  } else {
    fullTrackCache.delete(cacheKey);
  }

  const wantRemix = /\b(remix|mix|rework|dub|version)\b/i.test(normWantRaw);
  const wantAltAudio = /\b(karaoke|instrumental|cover|tributo|tribute|piano)\b/i.test(normWantRaw);
  const targetTitleNorm = normalizeMatchKey(cleanTitle);
  const targetTitleMoveNorm = normalizeMatchKey(normalizeMovementText(cleanTitle));
  const baseTitleNoParens = cleanTitle
    .replace(/\s*\([^)]{2,60}\)\s*/g, ' ')
    .replace(/\s*\[[^\]]{2,60}\]\s*/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const targetBaseTitleNoParensNorm =
    baseTitleNoParens.length >= 4 && normalizeMatchKey(baseTitleNoParens) !== targetTitleNorm
      ? normalizeMatchKey(baseTitleNoParens)
      : '';
  const targetArtistNorm = normalizeMatchKey(primaryArtist);

  const LIVE_TITLE_RE =
    /\b(live|directo|en\s+directo|en\s+vivo|ao\s+vivo|dal\s+vivo|en\s+concert|concierto|en\s+concierto|in\s+concert|concert|festival|unplugged|mtv\s+unplugged|tiny\s+desk|npr|bootleg|soundboard|sbd|audience\s+recording|fancam|fan\s+cam|on\s+stage|recital|live\s+at|live\s+from|live\s+in|live\s+on|live\s+session|live\s+sessions|live\s+version|sesion|sesiones|session|sessions|acustico|acustica|acoustic|en\s+gira|world\s+tour|on\s+tour|(?:gira|tour)\s+(?:19|20)\d{2}|rock\s+in\s+rio|rock\s+am\s+ring|primavera\s+sound|resurrection\s+fest|hellfest|wacken|glastonbury|coachella|lollapalooza|mad\s+cool|azkena|vina\s+rock|download\s+festival|woodstock|wembley|madison\s+square|wizink|palau\s+sant\s+jordi|red\s+rocks|o2\s+arena|budokan|vina\s+del\s+mar|bbc\s+sessions?|kexp|soundcheck)\b/i;
  const LIVE_DATE_RE = /\b(?:19|20)\d{2}[-./](?:0[1-9]|1[0-2])[-./](?:0[1-9]|[12]\d|3[01])\b|\b(?:0[1-9]|1[0-2])[-./](?:0[1-9]|[12]\d|3[01])[-./](?:19|20)\d{2}\b/;
  const LIVE_CHANNEL_RE =
    /\b(npr\s+music|tiny\s+desk|kexp|rock\s+in\s+rio|rock\s+am\s+ring|primavera\s+sound|resurrection\s+fest|hellfest|wacken|glastonbury|coachella|lollapalooza|mad\s+cool|azkena|vina\s+rock|download\s+festival|vina\s+del\s+mar|vevo\s+live|live\s+sessions?|live\s+at|concierto|festival|bootleg|soundboard)\b/i;
  const ALT_BAD_RE = isClassicalOrEnsemble
    ? /\b(karaoke|cover|covers|ai\s+cover|drum\s+cover|guitar\s+cover|bass\s+cover|vocal\s+cover|piano\s+cover|acoustic\s+cover|flute\s+cover|violin\s+cover|ukulele\s+cover|organ\s+cover|piano\s+tutorial|tributo|tribute|reaction|reaccion|tutorial|lesson|chords|tabs|ringtone|tono|midi|mid|general\s+midi|8-?\s*bit|16-?\s*bit|chiptune|chip\s+tune|musescore|timidity|fluidsynth|soundfont|lilypond|synthesia|music\s*box|caja\s+de\s+musica|polyphonic|famitracker|nintendo|gameboy|snes|nes|sega|kar|cdg|backing\s+track|play\s*along|minus\s+one|stems|multitrack|isolated|sequencer|synthesized|electronic\s+rendering|kalimba|kazoo|keytar|lullaby|cuna|doomer|vaporwave|daycore|lofi|lo\s+fi|16d|8d|432\s*hz|earrape|nightcore|slowed|sped\s*up|speed\s*up|pitch|reverb|tiktok|tik\s+tok|acapella|a\s+capella|vocals?\s+only|demo|maqueta|snippet|preview|teaser|phonk|bass\s+boosted|reddit)\b/i
    : /\b(karaoke|instrumental|cover|covers|ai\s+cover|drum\s+cover|guitar\s+cover|bass\s+cover|vocal\s+cover|piano\s+cover|acoustic\s+cover|flute\s+cover|violin\s+cover|ukulele\s+cover|organ\s+cover|piano\s+version|guitar\s+version|piano\s+tutorial|tributo|tribute|reaction|reaccion|tutorial|lesson|chords|tabs|ringtone|tono|midi|mid|general\s+midi|8-?\s*bit|16-?\s*bit|chiptune|chip\s+tune|musescore|timidity|fluidsynth|soundfont|lilypond|synthesia|music\s*box|caja\s+de\s+musica|polyphonic|famitracker|nintendo|gameboy|snes|nes|sega|kar|cdg|backing\s+track|play\s*along|minus\s+one|stems|multitrack|isolated|sequencer|synthesized|electronic\s+rendering|kalimba|kazoo|keytar|lullaby|cuna|doomer|vaporwave|daycore|lofi|lo\s+fi|16d|8d|432\s*hz|earrape|nightcore|slowed|sped\s*up|speed\s*up|pitch|reverb|tiktok|tik\s+tok|acapella|a\s+capella|vocals?\s+only|demo|maqueta|snippet|preview|teaser|phonk|bass\s+boosted|orchestral|symphonic|reddit)\b/i;
  const COMPILATION_ALBUM_RE =
    /\b(greatest\s+hits|best\s+of|the\s+best\s+oz|stay\s+oz|love\s+and\s+oz|celtic\s+land|rare\s+zds|anthology|antologia|essential|esencial|ultimate\s+collection|complete\s+collection|platinum\s+collection|gold\s+collection|coleccion|grandes\s+exitos|grandes\s+canciones|exitos\s+y\s+fracasos|lo\s+mejor(?:\s+de)?|recopilatorio|imprescindibles|resumen|basicos|discografia|box\s+set|serie\s+oro|decades\s+of|hits\s+of|episodio\s+(?:1|2|i|ii)[ºª°]?|rarezas|rarities|b-?sides|deep\s+cuts|soundtrack|bso|ost|clasicos|anniversarivm|fitografia|folktergeist|diabulus\s+in\s+opera|finisterra\s+opera\s+rock|a\s+costa\s+da\s+morte|madrid\s+las\s+ventas|barakaldo|jauria\s+de\s+perros\s+verdes|coces\s+al\s+aire|ni\s+presunto\s+ni\s+confeso)\b/i;
  const REISSUE_OR_REMASTER_RE =
    /\b(remaster(?:ed|izado|izada|ing)?|reeditado|reeditada|reedicion|reissue|re-?recorded|re-?recording|regrabado|regrabada|regrabacion|nueva\s+mezcla|new\s+mix|nueva\s+version|version\s+(?:19|20)\d{2}|(?:19|20)\d{2}\s+(?:remaster|mix|remix|version|edition|reedicion)|deluxe(?:\s+edition)?|expanded(?:\s+edition)?|special\s+edition|edicion\s+especial|anniversary(?:\s+edition)?|aniversario|collector'?s(?:\s+edition)?|legacy\s+edition|super\s+deluxe|bonus\s+tracks?)\b/i;
  const wantCompilation = COMPILATION_ALBUM_RE.test(normWantRaw);
  // Never disable the reissue/2004 penalty just because Deezer/Spotify baked "(Versión 2004)"
  // into the track title of an original album (e.g. Extremoduro - Dónde Están Mis Amigos).
  const wantReissue = false;

  const matchesEnsembleTokens = (candNorm: string, wantNorm: string): boolean => {
    const stop = new Set(['the', 'and', 'for', 'with', 'from', 'music', 'school', 'of', 'in', 'at']);
    const wantWords = wantNorm.split(/\s+/).filter((w) => w.length >= 4 && !stop.has(w));
    if (wantWords.length < 2) return false;
    let hits = 0;
    for (const w of wantWords) {
      if (candNorm.includes(w)) hits += 1;
    }
    return hits / wantWords.length >= 0.7;
  };

  const matchListedArtist = (channelText: string, titleText: string): { matched: boolean; isPrimary: boolean } => {
    const candChannelNorm = normalizeMatchKey(channelText || '');
    const candTitleNorm = normalizeMatchKey(titleText || '');
    for (let i = 0; i < allArtists.length; i += 1) {
      const a = allArtists[i];
      const aNorm = allArtistNorms[i];
      if (!aNorm) continue;
      if (
        artistNamesMatch(channelText || '', a) ||
        candChannelNorm.includes(aNorm) ||
        candTitleNorm.includes(aNorm) ||
        (aNorm.length >= 16 && matchesEnsembleTokens(candChannelNorm, aNorm))
      ) {
        return { matched: true, isPrimary: i === 0 };
      }
    }
    return { matched: false, isPrimary: false };
  };

  const isTitleExactOrMovementMatch = (rawCandTitle: string): boolean => {
    const cleanCandNorm = normalizeMatchKey(cleanLyricsTrackTitle(rawCandTitle) || rawCandTitle);
    const candTitleNorm = normalizeMatchKey(rawCandTitle);
    if (cleanCandNorm === targetTitleNorm || candTitleNorm === targetTitleNorm) return true;
    const cleanCandMove = normalizeMatchKey(normalizeMovementText(cleanLyricsTrackTitle(rawCandTitle) || rawCandTitle));
    const candMove = normalizeMatchKey(normalizeMovementText(rawCandTitle));
    return cleanCandMove === targetTitleMoveNorm || candMove === targetTitleMoveNorm;
  };

  const isLiveVideoCandidate = (
    titleText: string,
    channelText: string,
    albumText = '',
    opts?: { isMusicShelf?: boolean; durationSec?: number },
  ): boolean => {
    const nt = normalizeClassificationText(titleText || '');
    const nc = normalizeClassificationText(channelText || '');
    const na = normalizeClassificationText(albumText || '');
    const titleOrChannelLive =
      LIVE_TITLE_RE.test(nt) ||
      LIVE_CHANNEL_RE.test(nc) ||
      LIVE_DATE_RE.test(titleText || '') ||
      LIVE_DATE_RE.test(channelText || '');
    if (titleOrChannelLive) return true;
    const albumIsLive = LIVE_TITLE_RE.test(na) || LIVE_DATE_RE.test(albumText || '');
    if (!albumIsLive) return false;
    if (opts?.isMusicShelf && isTitleExactOrMovementMatch(titleText)) {
      const durDiff =
        expectedDuration > 45 && opts.durationSec
          ? Math.abs(opts.durationSec - expectedDuration)
          : 999;
      if (isClassicalOrEnsemble && matchListedArtist(channelText, titleText).matched && durDiff <= 10) {
        return false;
      }
      if (matchListedArtist(channelText, titleText).matched && durDiff <= 3) {
        return false;
      }
    }
    return true;
  };

  interface CandidateVideo {
    videoId: string;
    title: string;
    channel: string;
    album?: string;
    durationSec?: number;
    isMusicShelf: boolean;
    isLive: boolean;
    isCompilation: boolean;
    isReissue: boolean;
    score: number;
  }

  const scoreCandidate = (cand: Omit<CandidateVideo, 'score' | 'isLive' | 'isCompilation' | 'isReissue'>): number => {
    let score = cand.isMusicShelf ? 30 : 10;
    const rawCandTitle = cand.title || '';
    const rawCandAlbum = cand.album || '';
    const normCandFull = normalizeClassificationText(rawCandTitle);
    const normCandAlbum = normalizeClassificationText(rawCandAlbum);
    const candChannelNorm = normalizeMatchKey(cand.channel || '');
    const candAlbumNorm = normalizeMatchKey(cleanLyricsTrackTitle(rawCandAlbum) || rawCandAlbum);
    const candIsLive = isLiveVideoCandidate(rawCandTitle, cand.channel || '', rawCandAlbum, {
      isMusicShelf: cand.isMusicShelf,
      durationSec: cand.durationSec,
    });

    if (
      !wantAltAudio &&
      ALT_BAD_RE.test(
        `${normCandFull} ${normalizeClassificationText(cand.channel || '')} ${normCandAlbum}`,
      )
    ) {
      score -= 260;
    }
    if (/\bu\/[a-z0-9_-]+/i.test(rawCandTitle) || /\bu\/[a-z0-9_-]+/i.test(cand.channel || '')) {
      score -= 260;
    }
    if (
      !wantRemix &&
      /\b(remix|rmx|dnb|drum\s+(?:and\s+)?bass|dubstep|trance|hardcore\s+mix|dj\s+mix|club\s+mix|extended\s+mix|extended|mashup|mash\s+up|bootleg|rework|flip|edit|mixtape)\b/i.test(
        `${normCandFull} ${normCandAlbum}`,
      )
    ) {
      score -= 220;
    }
    if (!/\s[x×]\s|\bvs\.?\b/i.test(cleanRawTitle) && /\s[x×]\s|\bvs\.?\b/i.test(rawCandTitle)) {
      score -= 180;
    }
    if (!wantLive && candIsLive) {
      score -= 260;
    }
    if (wantLive && candIsLive) {
      score += 30;
    }

    const exactTitleMatch = isTitleExactOrMovementMatch(rawCandTitle);
    if (exactTitleMatch) {
      score += 56;
    } else if (
      allArtists.some((a) => isStrictNativeTrackTitleMatch(cleanTitle, rawCandTitle, a).matched) ||
      isStrictNativeTrackTitleMatch(
        normalizeMovementText(cleanTitle),
        normalizeMovementText(rawCandTitle),
        primaryArtist,
      ).matched
    ) {
      score += 42;
    } else if (
      targetBaseTitleNoParensNorm &&
      allArtists.some((a) => isStrictNativeTrackTitleMatch(baseTitleNoParens, rawCandTitle, a).matched)
    ) {
      score += 36;
    } else {
      score -= 180;
    }

    if (allArtistNorms.length > 0) {
      const artistCheck = matchListedArtist(cand.channel || '', rawCandTitle);
      if (artistCheck.matched) {
        score += artistCheck.isPrimary ? 46 : 42;
      } else {
        score -= 140;
      }
      if (candChannelNorm.endsWith('topic') || (targetArtistNorm && candChannelNorm.includes(`${targetArtistNorm} topic`))) {
        score += 55;
      }
      if (cand.isMusicShelf && exactTitleMatch) {
        score += 22;
      }
      if (/\b(official audio|audio oficial|topic)\b/i.test(normCandFull)) {
        score += 14;
      }
    }

    const candIsCompilation =
      COMPILATION_ALBUM_RE.test(normCandAlbum) || COMPILATION_ALBUM_RE.test(normCandFull);
    const candIsReissue =
      REISSUE_OR_REMASTER_RE.test(normCandAlbum) || REISSUE_OR_REMASTER_RE.test(normCandFull);

    if (targetAlbumNorm && candAlbumNorm) {
      const exactAlbumMatch = candAlbumNorm === targetAlbumNorm;
      const partialAlbumMatch =
        !exactAlbumMatch &&
        (candAlbumNorm.includes(targetAlbumNorm) || targetAlbumNorm.includes(candAlbumNorm));
      if (exactAlbumMatch) {
        score += candIsReissue && !wantReissue ? 30 : 95;
      } else if (partialAlbumMatch) {
        score += candIsReissue && !wantReissue ? 20 : 75;
      } else if (candIsCompilation && !wantCompilation) {
        score -= 130;
      }
    } else if (candIsCompilation && !wantCompilation) {
      score -= 75;
    }
    if (candIsReissue && !wantReissue) {
      score -= 95;
    }

    if (cand.durationSec) {
      const maxDefaultDur = isClassicalOrEnsemble ? 1200 : 540;
      if (cand.durationSec < 50 && (!expectedDuration || expectedDuration >= 50)) {
        score -= 200;
      } else if (expectedDuration > 45) {
        const diff = Math.abs(cand.durationSec - expectedDuration);
        if (diff <= 5) score += 44;
        else if (diff <= 10) score += 26;
        else if (diff <= 18) score += 4;
        else if (diff <= 30) score -= 25;
        else score -= 110;
      } else if (cand.durationSec > 90 && cand.durationSec < maxDefaultDur) {
        score += 10;
      }
    }
    return score;
  };

  try {
    const candidatesById = new Map<string, CandidateVideo>();
    const baseQuery = primaryArtist ? `${primaryArtist} ${cleanTitle}` : cleanTitle;
    const searchQuery = cleanAlbum ? `${baseQuery} ${cleanAlbum}` : baseQuery;

    const runYtmQuery = async (q: string) => {
      const ytmJson = (await postYtmJson(
        'search',
        { query: q, params: 'EgWKAQIIAWoMEAMQBBAJEAoQBRAV' },
        2600,
      )) as {
        contents?: {
          tabbedSearchResultsRenderer?: {
            tabs?: Array<{
              tabRenderer?: {
                content?: {
                  sectionListRenderer?: {
                    contents?: Array<{
                      musicShelfRenderer?: {
                        contents?: Array<{
                          musicResponsiveListItemRenderer?: {
                            playlistItemData?: { videoId?: string };
                            flexColumns?: Array<{
                              musicResponsiveListItemFlexColumnRenderer?: {
                                text?: { runs?: Array<{ text?: string }> };
                              };
                            }>;
                          };
                        }>;
                      };
                    }>;
                  };
                };
              };
            }>;
          };
        };
      } | null;

      const sections =
        ytmJson?.contents?.tabbedSearchResultsRenderer?.tabs?.[0]?.tabRenderer?.content
          ?.sectionListRenderer?.contents ?? [];
      const shelfItems = sections.flatMap((s) => s.musicShelfRenderer?.contents ?? []);
      for (const item of shelfItems.slice(0, 12)) {
        const r = item.musicResponsiveListItemRenderer;
        const vid = r?.playlistItemData?.videoId;
        if (!vid || !/^[a-zA-Z0-9_-]{11}$/.test(vid)) continue;
        const flex = r?.flexColumns ?? [];
        const title = (flex[0]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs ?? [])
          .map((x) => x.text || '')
          .join('');
        const metaParts = (flex[1]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs ?? [])
          .map((x) => x.text || '')
          .join('')
          .split('•')
          .map((p) => p.trim());
        const channel = metaParts[0] || '';
        const durText = metaParts.find((p) => /^\d+(?::\d{2}){1,2}$/.test(p));
        const albumPart =
          metaParts.length >= 2 && metaParts[1] && metaParts[1] !== durText && !/reproducciones|views/i.test(metaParts[1])
            ? metaParts[1]
            : '';
        const durationSec = parseDurationTextToSec(durText);
        const ntCand = normalizeClassificationText(title);
        const naCand = normalizeClassificationText(albumPart);
        const base = { videoId: vid, title, channel, album: albumPart, durationSec, isMusicShelf: true };
        candidatesById.set(vid, {
          ...base,
          isLive: isLiveVideoCandidate(title, channel, albumPart, { isMusicShelf: true, durationSec }),
          isCompilation: COMPILATION_ALBUM_RE.test(naCand) || COMPILATION_ALBUM_RE.test(ntCand),
          isReissue: REISSUE_OR_REMASTER_RE.test(naCand) || REISSUE_OR_REMASTER_RE.test(ntCand),
          score: scoreCandidate(base),
        });
      }
    };

    const hasCleanOriginalCandidate = () =>
      Array.from(candidatesById.values()).some(
        (c) =>
          c.score >= 55 &&
          (!c.isLive || wantLive) &&
          (wantCompilation || !c.isCompilation) &&
          (wantReissue || !c.isReissue),
      );

    let hadAlbumFallback = false;
    await runYtmQuery(searchQuery);
    const midScore = Array.from(candidatesById.values()).reduce((max, c) => Math.max(max, c.score), -999);
    if ((candidatesById.size === 0 || midScore < 55 || !hasCleanOriginalCandidate()) && cleanAlbum) {
      hadAlbumFallback = true;
      await runYtmQuery(baseQuery);
    }
    if (!hasCleanOriginalCandidate() && !wantCompilation) {
      await runYtmQuery(`${baseQuery} original`);
    }
    const afterBaseScore = Array.from(candidatesById.values()).reduce((max, c) => Math.max(max, c.score), -999);
    if (afterBaseScore < 55 && allArtists.length > 1) {
      const ensembleArtist =
        allArtists.slice(1).find((a) => /ensemble|orchestra|band|symphony|choir|philharmonic/i.test(a)) ||
        allArtists[1];
      if (ensembleArtist && ensembleArtist.toLowerCase() !== primaryArtist.toLowerCase()) {
        await runYtmQuery(`${cleanTitle} ${ensembleArtist}`);
      }
    }

    const bestYtmScore = Array.from(candidatesById.values()).reduce(
      (max, c) => Math.max(max, c.score),
      -999,
    );

    const matchingYtmCount = Array.from(candidatesById.values()).filter((c) => c.score >= 45).length;

    const runYtHtmlSearch = async (queryStr: string) => {
      const ytRes = await httpRequestText(
        `https://www.youtube.com/results?search_query=${encodeURIComponent(queryStr)}`,
        {
          headers: { 'User-Agent': UA_HEADER, 'Accept-Language': 'es-ES,es;q=0.9' },
          timeoutMs: 2200,
        },
      );
      const dataMatch = ytRes.ok ? ytRes.text.match(/var ytInitialData = (\{.+?\});<\/script>/) : null;
      if (dataMatch?.[1]) {
        const parsed = JSON.parse(dataMatch[1]) as {
          contents?: {
            twoColumnSearchResultsRenderer?: {
              primaryContents?: {
                sectionListRenderer?: {
                  contents?: Array<{
                    itemSectionRenderer?: {
                      contents?: Array<{
                        videoRenderer?: {
                          videoId?: string;
                          title?: { runs?: Array<{ text?: string }> };
                          ownerText?: { runs?: Array<{ text?: string }> };
                          lengthText?: { simpleText?: string };
                        };
                      }>;
                    };
                  }>;
                };
              };
            };
          };
        };
        const items =
          parsed.contents?.twoColumnSearchResultsRenderer?.primaryContents?.sectionListRenderer
            ?.contents?.[0]?.itemSectionRenderer?.contents ?? [];
        for (const entry of items.slice(0, 12)) {
          const v = entry.videoRenderer;
          const vid = v?.videoId;
          if (!vid || !/^[a-zA-Z0-9_-]{11}$/.test(vid) || candidatesById.has(vid)) continue;
          const title = (v.title?.runs ?? []).map((x) => x.text || '').join('');
          const channel = (v.ownerText?.runs ?? []).map((x) => x.text || '').join('');
          const durationSec = parseDurationTextToSec(v.lengthText?.simpleText);
          if (durationSec && durationSec > 900 && (!expectedDuration || expectedDuration < 600)) {
            continue;
          }
          const ntCand = normalizeClassificationText(title);
          const base = { videoId: vid, title, channel, durationSec, isMusicShelf: false };
          candidatesById.set(vid, {
            ...base,
            isLive: isLiveVideoCandidate(title, channel),
            isCompilation: COMPILATION_ALBUM_RE.test(ntCand),
            isReissue: REISSUE_OR_REMASTER_RE.test(ntCand),
            score: scoreCandidate(base),
          });
        }
      }
    };

    const skipHtmlScrape = isNative() && bestYtmScore >= 55 && candidatesById.size >= 1;
    let ranHtmlFallback = false;
    if (!skipHtmlScrape && (candidatesById.size === 0 || bestYtmScore < 55 || matchingYtmCount < 2)) {
      ranHtmlFallback = true;
      const effectiveQuery = hadAlbumFallback ? baseQuery : searchQuery;
      await runYtHtmlSearch(`${effectiveQuery} audio`);
    }

    const pickSorted = () => {
      const allPassing = Array.from(candidatesById.values()).filter((c) => c.score >= 35);
      const candidatePool = !wantLive ? allPassing.filter((c) => !c.isLive) : allPassing;
      return candidatePool.sort((a, b) => b.score - a.score);
    };

    let sorted = pickSorted();
    let finalList: string[];
    if (isNative()) {
      // If the track has a parenthetical subtitle (e.g. "Historias prohibidas (Nos tiramos a joder)"),
      // include subtitle-less official candidates too so age-gated primary uploads don't leave us empty.
      if (targetBaseTitleNoParensNorm && sorted.length < 5) {
        const fallbackQ = primaryArtist ? `${primaryArtist} ${baseTitleNoParens}` : baseTitleNoParens;
        await runYtmQuery(fallbackQ);
        sorted = pickSorted();
      }
      // Android ExoPlayer uses direct Innertube audio streams, never iframe embeds — skip slow embed HTML probes
      finalList = sorted.slice(0, 5).map((c) => c.videoId);
    } else {
      const checkedPlayable = new Map<string, boolean>();
      const probePlayable = async (list: CandidateVideo[]): Promise<CandidateVideo[]> => {
        const toCheck = list.filter((c) => !checkedPlayable.has(c.videoId)).slice(0, 6);
        if (toCheck.length > 0) {
          const flags = await Promise.all(toCheck.map((c) => isYouTubeEmbedPlayable(c.videoId)));
          toCheck.forEach((c, idx) => checkedPlayable.set(c.videoId, flags[idx]));
        }
        return list.filter((c) => checkedPlayable.get(c.videoId) === true);
      };

      let playable = await probePlayable(sorted.slice(0, 6));
      if (playable.length === 0) {
        const fallbackQ = targetBaseTitleNoParensNorm
          ? (primaryArtist ? `${primaryArtist} ${baseTitleNoParens}` : baseTitleNoParens)
          : baseQuery;
        if (targetBaseTitleNoParensNorm) {
          await runYtmQuery(fallbackQ);
        }
        if (!ranHtmlFallback || targetBaseTitleNoParensNorm) {
          await runYtHtmlSearch(`${fallbackQ} audio`);
        }
        sorted = pickSorted();
        playable = await probePlayable(sorted.slice(0, 8));
      }
      finalList = (playable.length > 0 ? playable : sorted.slice(0, 2))
        .slice(0, 3)
        .map((c) => c.videoId);
    }

    if (finalList.length > 0) {
      if (fullTrackCache.size > 2000) {
        const oldestKey = fullTrackCache.keys().next().value;
        if (oldestKey) fullTrackCache.delete(oldestKey);
      }
      fullTrackCache.set(cacheKey, { ts: Date.now(), videoIds: finalList });
    }
    return finalList;
  } catch {
    return [];
  }
}

export async function searchTrackCandidatesNative(params: {
  title: string;
  artist: string;
  album?: string;
  durationSec?: number;
  query?: string;
}): Promise<Array<{
  videoId: string;
  title: string;
  channel: string;
  album?: string;
  durationSec?: number;
  score: number;
  source: 'youtube' | 'youtube_music';
  thumbnailUrl?: string;
  isLive?: boolean;
  isCompilation?: boolean;
  isReissue?: boolean;
  isPlayable?: boolean;
}>> {
  const cleanRawTitle = (params.title || '').replace(/[\u00a0\u2000-\u200b]+/g, ' ').trim();
  const cleanRawArtist = (params.artist || '').replace(/[\u00a0\u2000-\u200b]+/g, ' ').trim();
  const cleanRawAlbum = (params.album || '').replace(/[\u00a0\u2000-\u200b]+/g, ' ').trim();
  const customQuery = (params.query || '').trim();
  const expectedDuration = params.durationSec && params.durationSec > 35 ? params.durationSec : 0;

  if (!cleanRawTitle && !customQuery) return [];

  const primaryArtist = cleanRawArtist.split(/,|\bfeat\.?\b|\bft\.?\b|\s&\s|\s;\s/i)[0]?.trim() || cleanRawArtist;
  const cleanTitle = cleanLyricsTrackTitle(cleanRawTitle) || cleanRawTitle;
  const cleanAlbum = cleanExpectedAlbumNative(cleanRawAlbum);
  const targetAlbumNorm = normalizeMatchKey(cleanAlbum);
  const targetTitleNorm = normalizeMatchKey(cleanTitle);
  const targetArtistNorm = normalizeMatchKey(primaryArtist);

  const LIVE_RE =
    /\b(live|directo|en\s+directo|en\s+vivo|concierto|in\s+concert|unplugged|tiny\s+desk|acustico|acustica|acoustic|folktergeist|diabulus\s+in\s+opera|madrid\s+las\s+ventas|barakaldo)\b/i;
  const COMP_RE =
    /\b(greatest\s+hits|best\s+of|the\s+best\s+oz|stay\s+oz|love\s+and\s+oz|celtic\s+land|rare\s+zds|anthology|antologia|essential|esencial|coleccion|grandes\s+exitos|exitos\s+y\s+fracasos|lo\s+mejor(?:\s+de)?|recopilatorio|imprescindibles|episodio\s+(?:1|2|i|ii)[ºª°]?|rarezas|rarities|fitografia|jauria\s+de\s+perros\s+verdes|coces\s+al\s+aire)\b/i;
  const REISSUE_RE =
    /\b(remaster(?:ed|izado|izada)?|reeditado|reeditada|reedicion|reissue|re-?recorded|regrabado|regrabada|nueva\s+version|version\s+(?:19|20)\d{2}|(?:19|20)\d{2}\s+(?:remaster|mix|version|edition|reedicion)|deluxe|edicion\s+especial|aniversario|anniversary|finisterra\s+opera\s+rock)\b/i;

  const baseQuery = customQuery || (primaryArtist ? `${primaryArtist} ${cleanTitle}` : cleanTitle);
  const queries = customQuery
    ? [customQuery]
    : Array.from(new Set([cleanAlbum ? `${baseQuery} ${cleanAlbum}` : '', baseQuery].filter(Boolean)));

  const byId = new Map<
    string,
    {
      videoId: string;
      title: string;
      channel: string;
      album?: string;
      durationSec?: number;
      score: number;
      source: 'youtube' | 'youtube_music';
      thumbnailUrl: string;
      isLive: boolean;
      isCompilation: boolean;
      isReissue: boolean;
      isPlayable: boolean;
    }
  >();

  const scoreItem = (item: {
    title: string;
    channel: string;
    album?: string;
    durationSec?: number;
    source: 'youtube' | 'youtube_music';
    isLive: boolean;
    isCompilation: boolean;
    isReissue: boolean;
  }): number => {
    let score = item.source === 'youtube_music' ? 25 : 10;
    const nt = normalizeMatchKey(cleanLyricsTrackTitle(item.title) || item.title);
    const nc = normalizeMatchKey(item.channel || '');
    const na = normalizeMatchKey(cleanLyricsTrackTitle(item.album || '') || item.album || '');
    if (targetTitleNorm && nt === targetTitleNorm) score += 50;
    else if (targetTitleNorm && nt.includes(targetTitleNorm)) score += 30;
    if (targetArtistNorm && (nc.includes(targetArtistNorm) || nt.includes(targetArtistNorm))) score += 40;
    if (nc.endsWith('topic')) score += 45;
    if (targetAlbumNorm && ((na && (na === targetAlbumNorm || na.includes(targetAlbumNorm))) || nt.includes(targetAlbumNorm))) {
      score += item.isReissue ? 20 : 80;
    }
    if (item.isLive) score -= 90;
    if (item.isCompilation) score -= 60;
    if (item.isReissue) score -= 50;
    if (expectedDuration > 45 && item.durationSec) {
      const diff = Math.abs(item.durationSec - expectedDuration);
      if (diff <= 5) score += 35;
      else if (diff <= 12) score += 18;
      else if (diff <= 22) score += 4;
      else score -= 35;
    }
    return score;
  };

  try {
    for (const q of queries) {
      const ytmJson = (await postYtmJson(
        'search',
        { query: q, params: 'EgWKAQIIAWoMEAMQBBAJEAoQBRAV' },
        3200,
      )) as {
        contents?: {
          tabbedSearchResultsRenderer?: {
            tabs?: Array<{
              tabRenderer?: {
                content?: {
                  sectionListRenderer?: {
                    contents?: Array<{
                      musicShelfRenderer?: {
                        contents?: Array<{
                          musicResponsiveListItemRenderer?: {
                            playlistItemData?: { videoId?: string };
                            flexColumns?: Array<{
                              musicResponsiveListItemFlexColumnRenderer?: {
                                text?: { runs?: Array<{ text?: string }> };
                              };
                            }>;
                          };
                        }>;
                      };
                    }>;
                  };
                };
              };
            }>;
          };
        };
      } | null;

      const sections =
        ytmJson?.contents?.tabbedSearchResultsRenderer?.tabs?.[0]?.tabRenderer?.content
          ?.sectionListRenderer?.contents ?? [];
      const shelfItems = sections.flatMap((s) => s.musicShelfRenderer?.contents ?? []);
      for (const entry of shelfItems.slice(0, 10)) {
        const r = entry.musicResponsiveListItemRenderer;
        const vid = r?.playlistItemData?.videoId;
        if (!vid || !/^[a-zA-Z0-9_-]{11}$/.test(vid) || byId.has(vid)) continue;
        const flex = r?.flexColumns ?? [];
        const title = (flex[0]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs ?? [])
          .map((x) => x.text || '')
          .join('');
        const metaParts = (flex[1]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs ?? [])
          .map((x) => x.text || '')
          .join('')
          .split('•')
          .map((p) => p.trim());
        const channel = metaParts[0] || '';
        const durText = metaParts.find((p) => /^\d+(?::\d{2}){1,2}$/.test(p));
        const albumPart =
          metaParts.length >= 2 && metaParts[1] && metaParts[1] !== durText && !/reproducciones|views/i.test(metaParts[1])
            ? metaParts[1]
            : '';
        const durationSec = parseDurationTextToSec(durText);
        const hay = normalizeClassificationText(`${title} ${channel} ${albumPart}`);
        const cand = {
          videoId: vid,
          title,
          channel,
          album: albumPart || undefined,
          durationSec,
          source: 'youtube_music' as const,
          thumbnailUrl: `https://i.ytimg.com/vi/${vid}/mqdefault.jpg`,
          isLive: LIVE_RE.test(hay),
          isCompilation: COMP_RE.test(hay),
          isReissue: REISSUE_RE.test(hay),
          isPlayable: true,
        };
        byId.set(vid, { ...cand, score: scoreItem(cand) });
      }
    }

    const ytRes = await httpRequestText(
      `https://www.youtube.com/results?search_query=${encodeURIComponent(baseQuery)}`,
      {
        headers: { 'User-Agent': UA_HEADER, 'Accept-Language': 'es-ES,es;q=0.9' },
        timeoutMs: 3200,
      },
    );
    const dataMatch = ytRes.ok ? ytRes.text.match(/var ytInitialData = (\{.+?\});<\/script>/) : null;
    if (dataMatch?.[1]) {
      const parsed = JSON.parse(dataMatch[1]) as {
        contents?: {
          twoColumnSearchResultsRenderer?: {
            primaryContents?: {
              sectionListRenderer?: {
                contents?: Array<{
                  itemSectionRenderer?: {
                    contents?: Array<{
                      videoRenderer?: {
                        videoId?: string;
                        title?: { runs?: Array<{ text?: string }> };
                        ownerText?: { runs?: Array<{ text?: string }> };
                        lengthText?: { simpleText?: string };
                      };
                    }>;
                  };
                }>;
              };
            };
          };
        };
      };
      const items =
        parsed.contents?.twoColumnSearchResultsRenderer?.primaryContents?.sectionListRenderer
          ?.contents?.[0]?.itemSectionRenderer?.contents ?? [];
      for (const entry of items.slice(0, 10)) {
        const v = entry.videoRenderer;
        const vid = v?.videoId;
        if (!vid || !/^[a-zA-Z0-9_-]{11}$/.test(vid) || byId.has(vid)) continue;
        const title = (v.title?.runs ?? []).map((x) => x.text || '').join('');
        const channel = (v.ownerText?.runs ?? []).map((x) => x.text || '').join('');
        const durationSec = parseDurationTextToSec(v.lengthText?.simpleText);
        if (durationSec && durationSec > 1200 && (!expectedDuration || expectedDuration < 600)) {
          continue;
        }
        const hay = normalizeClassificationText(`${title} ${channel}`);
        const cand = {
          videoId: vid,
          title,
          channel,
          durationSec,
          source: 'youtube' as const,
          thumbnailUrl: `https://i.ytimg.com/vi/${vid}/mqdefault.jpg`,
          isLive: LIVE_RE.test(hay),
          isCompilation: COMP_RE.test(hay),
          isReissue: REISSUE_RE.test(hay),
          isPlayable: true,
        };
        byId.set(vid, { ...cand, score: scoreItem(cand) });
      }
    }

    return Array.from(byId.values())
      .sort((a, b) => b.score - a.score)
      .slice(0, 12);
  } catch {
    return Array.from(byId.values())
      .sort((a, b) => b.score - a.score)
      .slice(0, 12);
  }
}

export const NATIVE_VR_USER_AGENT =
  'com.google.android.apps.youtube.vr.oculus/1.60.19 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip';

const NATIVE_IOS_USER_AGENT =
  'com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X;)';

const NATIVE_ANDROID_USER_AGENT =
  'com.google.android.youtube/20.10.38 (Linux; U; Android 14; es_ES) gzip';

export interface NativeAudioCandidate {
  url: string;
  userAgent: string;
  videoId: string;
  source?:
    | 'youtube'
    | 'internet-archive'
    | 'audius'
    | 'soundcloud'
    | 'odysee'
    | 'dailymotion'
    | 'peertube'
    | 'bandcamp'
    | 'funkwhale'
    | 'wikimedia';
  format?: 'flac' | 'wav' | 'm4a' | 'mp3' | 'ogg' | 'aac-hls' | 'opus' | 'mp4' | 'unknown';
  bitrateKbps?: number;
  qualityScore?: number;
  durationSec?: number;
  ext?: string;
  mimeType?: string;
  isVerifiedOfficial?: boolean;
}

const directAudioCandidatesCache = new Map<
  string,
  { ts: number; candidates: NativeAudioCandidate[] }
>();

let cachedYtVisitor: { ts: number; visitorData: string; apiKey: string } | null = null;

async function getYouTubeVisitorContext(sampleVideoId?: string): Promise<{
  visitorData: string;
  apiKey: string;
}> {
  if (cachedYtVisitor && Date.now() - cachedYtVisitor.ts < 30 * 60 * 1000) {
    return cachedYtVisitor;
  }
  const targetUrl = sampleVideoId
    ? `https://www.youtube.com/embed/${encodeURIComponent(sampleVideoId)}`
    : 'https://www.youtube.com/embed/dQw4w9WgXcQ';
  try {
    const res = await httpRequestText(targetUrl, {
      headers: { 'User-Agent': UA_HEADER, 'Accept-Language': 'es-ES,es;q=0.9' },
      timeoutMs: 2800,
    });
    if (res.ok && res.text) {
      const apiKey = res.text.match(/"INNERTUBE_API_KEY":"([^"]+)"/)?.[1] || '';
      const visitorData = res.text.match(/"VISITOR_DATA":"([^"]+)"/)?.[1] || '';
      if (apiKey || visitorData) {
        cachedYtVisitor = { ts: Date.now(), visitorData, apiKey };
        return cachedYtVisitor;
      }
    }
  } catch {
    // Ignore
  }
  return { visitorData: '', apiKey: '' };
}

interface InnertubePlayerResponse {
  playabilityStatus?: { status?: string };
  streamingData?: {
    hlsManifestUrl?: string;
    adaptiveFormats?: Array<{ mimeType?: string; bitrate?: number; url?: string; itag?: number }>;
    formats?: Array<{ mimeType?: string; bitrate?: number; url?: string; itag?: number }>;
  };
}

function extractCandidatesFromPlayerResponse(
  res: InnertubePlayerResponse | null,
  videoId: string,
  userAgent: string,
): NativeAudioCandidate[] {
  if (!res || res.playabilityStatus?.status !== 'OK') return [];
  const out: NativeAudioCandidate[] = [];
  const seen = new Set<string>();
  const pushUrl = (url?: string) => {
    if (!url || seen.has(url)) return;
    seen.add(url);
    out.push({ url, userAgent, videoId, source: 'youtube', isVerifiedOfficial: true });
  };

  const adaptive = res.streamingData?.adaptiveFormats ?? [];
  const audioMp4 = adaptive
    .filter((f) => Boolean(f.url) && /^audio\/mp4/i.test(f.mimeType || ''))
    .sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0));
  const audioWebm = adaptive
    .filter((f) => Boolean(f.url) && /^audio\/webm/i.test(f.mimeType || ''))
    .sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0));
  const progressive = (res.streamingData?.formats ?? [])
    .filter((f) => Boolean(f.url) && /mp4/i.test(f.mimeType || ''))
    .sort((a, b) => (a.bitrate || 0) - (b.bitrate || 0));

  for (const f of audioMp4.slice(0, 2)) pushUrl(f.url);
  if (res.streamingData?.hlsManifestUrl) {
    pushUrl(res.streamingData.hlsManifestUrl);
  }
  for (const f of audioWebm.slice(0, 1)) pushUrl(f.url);
  for (const f of progressive.slice(0, 1)) pushUrl(f.url);
  return out;
}

const nativeScClientCache: { ts: number; id: string | null } = { ts: 0, id: null };
const nativeScCandidatesCache = new Map<
  string,
  { ts: number; candidates: NativeAudioCandidate[] }
>();
const NATIVE_SC_VARIANT_KEYWORDS = [
  'remix',
  'rmx',
  'dnb',
  'drum bass',
  'drum and bass',
  'dubstep',
  'trance',
  'bootleg',
  'slowed',
  'reverb',
  'sped up',
  'speed up',
  'daycore',
  'doomer',
  'vaporwave',
  'nightcore',
  'mashup',
  'mash up',
  'megamix',
  'dj mix',
  'club mix',
  'extended mix',
  'medley',
  'popurri',
  'cover',
  'covers',
  'ai cover',
  'drum cover',
  'guitar cover',
  'bass cover',
  'vocal cover',
  'piano cover',
  'acoustic cover',
  'flute cover',
  'violin cover',
  'ukulele cover',
  'organ cover',
  'piano version',
  'guitar version',
  'piano tutorial',
  'guitar tutorial',
  'piano instrumental',
  'karaoke',
  'instrumental',
  'backing track',
  'play along',
  'playalong',
  'minus one',
  'stems',
  'multitrack',
  'isolated',
  'midi',
  'mid',
  'general midi',
  'midi file',
  'midi version',
  'midi cover',
  '8bit',
  '8 bit',
  '16bit',
  '16 bit',
  'chiptune',
  'chip tune',
  'musescore',
  'timidity',
  'fluidsynth',
  'soundfont',
  'lilypond',
  'synthesia',
  'music box',
  'musicbox',
  'caja de musica',
  'polyphonic',
  'famitracker',
  'nintendo',
  'gameboy',
  'snes',
  'nes',
  'sega',
  'kar',
  'cdg',
  'sequencer',
  'electronic rendering',
  'synthesized',
  'kalimba',
  'kazoo',
  'keytar',
  'recorder',
  'lullaby',
  'cuna',
  'reddit',
  '8d',
  'tribute',
  'tributo',
  'parody',
  '1 hour',
  'loop',
  'chipmunk',
  'bass boosted',
  'cumbia',
  'salsa',
  'bachata',
  'merengue',
  'banda',
  'remake',
  'flip',
  'type beat',
  'acoustic',
  'acustico',
  'acustica',
  'live',
  'directo',
  'en vivo',
  'en directo',
  'ao vivo',
  'dal vivo',
  'en concert',
  'concert',
  'concierto',
  'en concierto',
  'in concert',
  'festival',
  'gira',
  'en gira',
  'world tour',
  'on tour',
  'unplugged',
  'mtv unplugged',
  'tiny desk',
  'npr',
  'kexp',
  'bbc session',
  'bbc sessions',
  'session',
  'sessions',
  'sesion',
  'sesiones',
  'soundcheck',
  'soundboard',
  'sbd',
  'audience recording',
  'fancam',
  'fan cam',
  'on stage',
  'recital',
  'wacken',
  'hellfest',
  'glastonbury',
  'coachella',
  'lollapalooza',
  'rock in rio',
  'rock am ring',
  'primavera sound',
  'resurrection fest',
  'azkena',
  'vina rock',
  'mad cool',
  'download festival',
  'woodstock',
  'wembley',
  'madison square',
  'wizink',
  'palau sant jordi',
  'red rocks',
  'o2 arena',
  'budokan',
  'live session',
  'live sessions',
  'live version',
  'live at',
  'live in',
  'live from',
  'live on',
  'lofi',
  'lo fi',
  'hardstyle',
  'phonk',
  'drill',
  'tiktok',
  'tik tok',
  'sped',
  'pitch',
  '16d',
  '432hz',
  '432 hz',
  'earrape',
  'edit',
  'rework',
  'extended',
  'acapella',
  'a capella',
  'vocals only',
  'demo',
  'snippet',
  'preview',
  'teaser',
  'reaction',
  'reaccion',
  'tutorial',
  'lesson',
  'chords',
  'tabs',
  'ringtone',
  'tono',
  'mixtape',
  'radio edit',
  'orchestral',
  'symphonic',
  'spanish version',
  'english version',
  'version en',
  'drummer',
  'drums',
  'baterista',
  'bateria',
  'guitarist',
  'guitarrista',
  'bassist',
  'bajista',
  'bassyt',
  'bass tab',
  'drumless',
  'guitarless',
  'bassless',
  'drop b',
  'drop c',
  'drop d',
  'drop a',
  'standard tuning',
  'half step',
  'tuning',
  'mix mastering',
  'mix and mastering',
  'remastered by',
  'fan mix',
  'fan made',
  'fanmade',
  'my mix',
  'amateur',
  'reupload',
  'mp3 70k',
  'mp3 64k',
  '70k',
  '64k',
  'treatment',
  'slowed down',
  'pitched',
  'pitch',
  'vocal only',
  'no vocals',
  'no drums',
  'no guitar',
  'no bass',
  'jam track',
  'practice track',
  'edits',
  'reggae',
  'regueton',
  'reggaeton',
  'metal version',
  'rock version',
  'punk version',
  'lofi',
  'lo fi',
  '528hz',
  '528 hz',
  'bass boost',
  'ai cover',
];

const NATIVE_USERNAME_COVER_RE =
  /\b(drummer|drum|drums|baterista|bateria|guitarist|guitarrista|bassist|bajista|bassyt|bass|pianist|violinist|vocalist|cover|covers|karaoke|tribute|tributo|remix|rmx|edits|dj|bootleg|live|midi|chiptune|8bit)\b/i;

const NATIVE_LOW_QUALITY_RE = /(?:^|[^a-z0-9])(mp3[\s_-]*(?:48|56|64|70|80|96)k|low\s*quality|bad\s*quality|recorded\s*on\s*phone)(?![a-z0-9])/i;

const NATIVE_TAG_BAD_RE =
  /\b(cover|covers|ai\s*cover|drum\s*cover|guitar\s*cover|bass\s*cover|vocal\s*cover|piano\s*cover|acoustic\s*cover|drummer|drumless|guitarless|bassless|drop\s*[abcd]|tuning|mix\s*(?:&|and)\s*mastering|fan\s*mix|amateur|tribute|tributo|karaoke|instrumental|remix|rmx|mashup|bootleg|midi|mid|general\s*midi|8-?\s*bit|16-?\s*bit|chiptune|chip\s*tune|musescore|timidity|fluidsynth|soundfont|lilypond|synthesia|music\s*box|musicbox|famitracker|polyphonic|ringtone|live|directo|en\s+directo|en\s+vivo|ao\s+vivo|dal\s+vivo|concert|concierto|unplugged|soundboard|fancam|slowed|sped\s*up|speed\s*up|nightcore|reverb|bass\s*boost(?:ed)?|backing\s*track|play\s*along|playalong|minus\s*one|stems|multitrack|isolated|reddit|sequencer|synthesized|electronic\s+rendering|lullaby|cuna|vaporwave|daycore|doomer|reggae)\b/i;

const NATIVE_MIDI_SYNTH_RE =
  /\b(midi|mid|general\s*midi|midi\s*file|midi\s*version|midi\s*cover|musescore|lilypond|timidity|fluidsynth|soundfont|synthesia|sequencer|electronic\s+rendering|synthesized|8-?\s*bit|16-?\s*bit|chiptune|chip\s*tune|famitracker|music\s*box|musicbox|polyphonic|kar|cdg|ringtone)\b/i;

const NATIVE_REDDIT_USER_RE = /\bu\/[a-z0-9_-]+/i;
const NATIVE_LIVE_DATE_RE = /\b(?:19|20)\d{2}[-./](?:0[1-9]|1[0-2])[-./](?:0[1-9]|[12]\d|3[01])\b/;
const NATIVE_LIVE_TOUR_YEAR_RE = /\b(?:gira|tour)\s+(?:19|20)\d{2}\b/i;

function hasUnwantedNativeTagVariant(wantTitle: string, tagText: string): boolean {
  if (!tagText) return false;
  const wantNorm = normalizeClassificationText(wantTitle);
  const tagNorm = normalizeClassificationText(tagText);
  const match = tagNorm.match(NATIVE_TAG_BAD_RE);
  if (!match) return false;
  return !wantNorm.includes(match[0]);
}

function hasUnwantedNativeScVariant(wantTitle: string, candidateTitle: string): boolean {
  if (NATIVE_REDDIT_USER_RE.test(candidateTitle) && !NATIVE_REDDIT_USER_RE.test(wantTitle)) {
    return true;
  }
  if (!/\s[x×]\s|\bvs\.?\b/i.test(wantTitle) && /\s[x×]\s|\bvs\.?\b/i.test(candidateTitle)) {
    return true;
  }
  const wantNorm = normalizeMatchKey(wantTitle);
  const candNorm = normalizeMatchKey(candidateTitle);
  if (
    !NATIVE_LIVE_DATE_RE.test(wantTitle) &&
    NATIVE_LIVE_DATE_RE.test(candidateTitle)
  ) {
    return true;
  }
  if (
    !NATIVE_LIVE_TOUR_YEAR_RE.test(wantNorm) &&
    NATIVE_LIVE_TOUR_YEAR_RE.test(candNorm)
  ) {
    return true;
  }
  for (const kw of NATIVE_SC_VARIANT_KEYWORDS) {
    const re = new RegExp(`\\b${kw}\\b`, 'i');
    if (re.test(candNorm) && !re.test(wantNorm)) {
      return true;
    }
  }
  return false;
}

const NATIVE_BENIGN_EXTRA_TOKENS = new Set([
  'official',
  'oficial',
  'audio',
  'video',
  'remaster',
  'remastered',
  'remasterizado',
  'remasterizada',
  'hd',
  'hq',
  'flac',
  'lossless',
  'album',
  'version',
  'single',
  'original',
  'explicit',
  'clean',
  'studio',
  'mono',
  'stereo',
  'lyric',
  'lyrics',
  'letra',
  'music',
  'by',
  'from',
  'feat',
  'ft',
  'edition',
  'edicion',
  'deluxe',
  'anniversary',
  'aniversario',
  'digital',
]);

function stripTrailingTrackNumberNative(raw: string): string {
  return raw.replace(/^\s*\d{1,3}\s*[-._)]\s+/, '').trim();
}

function isStrictNativeTrackTitleMatch(
  wantCleanTitle: string,
  itemRawTitle: string,
  primaryArtist: string,
): { matched: boolean; exact: boolean } {
  const wantNorm = normalizeMatchKey(cleanLyricsTrackTitle(wantCleanTitle) || wantCleanTitle);
  if (!wantNorm) return { matched: false, exact: false };
  const artistTokenSet = new Set(
    normalizeMatchKey(primaryArtist)
      .split(/\s+/)
      .filter((t) => t.length > 0),
  );
  const wantTokens = wantNorm.split(/\s+/).filter((t) => t.length > 0);
  const wantTokenSet = new Set(wantTokens);

  const testSegment = (rawSeg: string): { matched: boolean; exact: boolean } => {
    const deNum = stripTrailingTrackNumberNative(rawSeg);
    const cleaned = cleanLyricsTrackTitle(deNum) || deNum;
    const segNorm = normalizeMatchKey(cleaned);
    if (!segNorm) return { matched: false, exact: false };
    if (segNorm === wantNorm) return { matched: true, exact: true };

    const segTokens = segNorm.split(/\s+/).filter((t) => t.length > 0);
    if (segTokens.length < wantTokens.length) return { matched: false, exact: false };
    const segTokenSet = new Set(segTokens);
    if (!wantTokens.every((t) => segTokenSet.has(t))) {
      return { matched: false, exact: false };
    }
    const extras = segTokens.filter((t) => !wantTokenSet.has(t));
    if (extras.length === 0) return { matched: true, exact: true };
    const allExtrasAllowed = extras.every(
      (t) =>
        NATIVE_BENIGN_EXTRA_TOKENS.has(t) ||
        artistTokenSet.has(t) ||
        /^(?:19|20)\d{2}$/.test(t),
    );
    return allExtrasAllowed ? { matched: true, exact: false } : { matched: false, exact: false };
  };

  // First test full title
  const fullTest = testSegment(itemRawTitle);
  if (fullTest.matched) return fullTest;

  // Test dash-separated segments (e.g., "Coldplay - Yellow (Official Audio)")
  // ONLY if the other dash segment is the artist or benign release metadata (reject "Title - u/User" or "Title - Cover")
  const rawParts = itemRawTitle
    .split(/\s+[-–—]\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (rawParts.length >= 2) {
    for (let i = 0; i < rawParts.length; i += 1) {
      const segRes = testSegment(rawParts[i]);
      if (!segRes.matched) continue;
      const others = rawParts.filter((_, idx) => idx !== i);
      const othersOk = others.every((other) => {
        const oNorm = normalizeMatchKey(cleanLyricsTrackTitle(other) || other);
        if (!oNorm) return true;
        if (primaryArtist && artistNamesMatch(other, primaryArtist)) return true;
        const oTokens = oNorm.split(/\s+/).filter(Boolean);
        return oTokens.every(
          (t) =>
            artistTokenSet.has(t) ||
            NATIVE_BENIGN_EXTRA_TOKENS.has(t) ||
            /^(?:19|20)\d{2}$/.test(t),
        );
      });
      if (othersOk) return segRes;
    }
  }
  return { matched: false, exact: false };
}

function stripEditorialBracketsNative(raw: string): string {
  return raw
    .replace(/<[^>]+>/g, ' ')
    .replace(/[【\[《(][^】\]》)]*[】\]》)]/g, ' ')
    .replace(/#\S+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function hasSuspiciousUploaderName(wantArtist: string, uploaderName: string): boolean {
  if (!uploaderName) return false;
  const wantArtNorm = normalizeMatchKey(wantArtist);
  const upNorm = normalizeMatchKey(uploaderName);
  const match = upNorm.match(NATIVE_USERNAME_COVER_RE);
  if (!match) return false;
  return !wantArtNorm.includes(match[0]);
}

function hasUnwantedNativeFullVariant(wantTitle: string, candidateRawTitle: string): boolean {
  if (hasUnwantedNativeScVariant(wantTitle, candidateRawTitle)) return true;
  if (NATIVE_LOW_QUALITY_RE.test(candidateRawTitle) && !NATIVE_LOW_QUALITY_RE.test(wantTitle)) {
    return true;
  }
  const wantNorm = normalizeClassificationText(wantTitle);
  const candLower = candidateRawTitle.toLowerCase();
  const extraPatterns: Array<[RegExp, RegExp]> = [
    [/纯伴奏|伴奏|无人声|消音|卡拉ok/i, /\b(instrumental|karaoke)\b/i],
    [/drumless|无鼓|鼓谱|贝斯|吉他谱|钢琴版|钢琴|翻唱|教学|bateria|tabs?\b/i, /\b(drum|drums|bass|guitar|piano|cover|tutorial)\b/i],
  ];
  for (const [candRe, wantRe] of extraPatterns) {
    if (candRe.test(candLower) && !wantRe.test(wantNorm)) return true;
  }
  return false;
}

const SC_CLIENT_ID_STORAGE_KEY = 'sonora_sc_client_id_v1';
let inflightScClientIdPromise: Promise<string | null> | null = null;

async function getSoundCloudClientIdNative(forceRefresh = false): Promise<string | null> {
  if (forceRefresh) {
    nativeScClientCache.id = '';
    nativeScClientCache.ts = 0;
    if (typeof window !== 'undefined') {
      try {
        window.localStorage.removeItem(SC_CLIENT_ID_STORAGE_KEY);
      } catch {
        // Ignore storage errors
      }
    }
  } else {
    if (nativeScClientCache.id && Date.now() - nativeScClientCache.ts < 12 * 60 * 60 * 1000) {
      return nativeScClientCache.id;
    }
    if (typeof window !== 'undefined') {
      try {
        const raw = window.localStorage.getItem(SC_CLIENT_ID_STORAGE_KEY);
        if (raw) {
          const parsed = JSON.parse(raw) as { id?: string; ts?: number };
          if (parsed.id && parsed.ts && Date.now() - parsed.ts < 12 * 60 * 60 * 1000) {
            nativeScClientCache.id = parsed.id;
            nativeScClientCache.ts = parsed.ts;
            return parsed.id;
          }
        }
      } catch {
        // Ignore storage errors
      }
    }
  }
  if (inflightScClientIdPromise) return inflightScClientIdPromise;

  inflightScClientIdPromise = (async () => {
    try {
      const htmlRes = await httpRequestText('https://soundcloud.com', {
        headers: { 'User-Agent': UA_HEADER },
        timeoutMs: 3200,
      });
      if (!htmlRes.ok || !htmlRes.text) return null;
      const scriptUrls = Array.from(
        htmlRes.text.matchAll(/https:\/\/a-v2\.sndcdn\.com\/assets\/[^"']+\.js/g),
      )
        .map((m) => m[0])
        .slice(-6);
      const jsResults = await Promise.all(
        scriptUrls.map((su) =>
          httpRequestText(su, { timeoutMs: 2800 })
            .then((r) => (r.ok ? r.text.match(/client_id:"([a-zA-Z0-9]{20,40})"/)?.[1] ?? null : null))
            .catch(() => null),
        ),
      );
      const foundId = jsResults.find((id): id is string => Boolean(id)) ?? null;
      if (foundId) {
        const now = Date.now();
        nativeScClientCache.ts = now;
        nativeScClientCache.id = foundId;
        if (typeof window !== 'undefined') {
          try {
            window.localStorage.setItem(SC_CLIENT_ID_STORAGE_KEY, JSON.stringify({ id: foundId, ts: now }));
          } catch {
            // Ignore storage errors
          }
        }
        return foundId;
      }
    } catch {
      // Ignore SoundCloud bootstrap failures
    } finally {
      inflightScClientIdPromise = null;
    }
    return null;
  })();

  return inflightScClientIdPromise;
}

export function prewarmNativeAudioResolvers(): void {
  if (!isNative()) return;
  void getSoundCloudClientIdNative();
  void getYouTubeVisitorContext();
}

const inflightScCandidates = new Map<string, Promise<NativeAudioCandidate[]>>();

async function resolveSoundCloudCandidatesNative(
  title: string,
  artist: string,
  expectedDurationSec?: number,
  forceRefresh = false,
  album?: string,
): Promise<NativeAudioCandidate[]> {
  if (!isNative() || !title.trim()) return [];
  const cleanTitle = cleanLyricsTrackTitle(title) || title;
  const cleanAlbum = cleanExpectedAlbumNative(album);
  const wantAlbumNorm = normalizeMatchKey(cleanAlbum);
  const primaryArtist =
    artist.split(/,|\bfeat\.?\b|\bft\.?\b|\s&\s|\sx\s/i)[0].trim() || artist;
  const wantLiveSc = /\b(live|directo|en\s+directo|en\s+vivo|ao\s+vivo|dal\s+vivo|concierto|en\s+concierto|in\s+concert|concert|unplugged|tiny\s+desk|bootleg|acustico|acoustic|sesion|session)\b/i.test(
    normalizeClassificationText(`${title} ${cleanAlbum}`),
  );
  const cacheKey = `${normalizeMatchKey(cleanTitle)}::${normalizeArtistKey(primaryArtist)}::${wantAlbumNorm}::${
    wantLiveSc ? 'live' : 'studio'
  }`;
  if (forceRefresh) {
    nativeScCandidatesCache.delete(cacheKey);
  } else {
    const cached = nativeScCandidatesCache.get(cacheKey);
    if (cached && Date.now() - cached.ts < 20 * 60 * 1000 && cached.candidates.length > 0) {
      return cached.candidates;
    }
    const inflight = inflightScCandidates.get(cacheKey);
    if (inflight) return inflight;
  }

  const query = primaryArtist ? `${primaryArtist} ${cleanTitle}` : cleanTitle;
  const wantArtistNorm = normalizeMatchKey(primaryArtist);

  try {
    type NativeScTrackItem = {
      id?: number;
      title?: string;
      duration?: number;
      policy?: string;
      tag_list?: string;
      user?: { username?: string; verified?: boolean };
      publisher_metadata?: { artist?: string; album_title?: string };
      media?: {
        transcodings?: Array<{
          url?: string;
          format?: { protocol?: string; mime_type?: string };
        }>;
      };
    };

    const scoreItems = (items: NativeScTrackItem[]) => {
      const scored: Array<{
        score: number;
        trackId: string;
        transcodingUrl: string;
        isHls: boolean;
        isVerifiedOfficial: boolean;
      }> = [];

      for (const item of items) {
        const durMs = item.duration || 0;
        if (!item.title || item.policy === 'SNIP' || durMs < 60000 || durMs > 540000) {
          continue;
        }
        if (!expectedDurationSec && durMs > 460000) continue;
        if (hasUnwantedNativeFullVariant(title, item.title)) continue;
        if (
          item.user?.username &&
          (hasUnwantedNativeScVariant(title, item.user.username) ||
            hasSuspiciousUploaderName(primaryArtist, item.user.username))
        ) {
          continue;
        }
        if (item.publisher_metadata?.album_title && hasUnwantedNativeScVariant(`${title} ${cleanAlbum}`, item.publisher_metadata.album_title)) {
          continue;
        }
        if (item.tag_list && hasUnwantedNativeTagVariant(title, item.tag_list)) {
          continue;
        }
        const titleMatch = isStrictNativeTrackTitleMatch(
          cleanTitle,
          item.title,
          primaryArtist,
        );
        if (!titleMatch.matched) continue;

        const itemTitleNorm = normalizeMatchKey(cleanLyricsTrackTitle(item.title) || item.title);
        const itemUserRaw = item.user?.username || '';
        const itemPubRaw = item.publisher_metadata?.artist || '';
        const itemUserNorm = normalizeMatchKey(itemUserRaw);
        const itemPubNorm = normalizeMatchKey(itemPubRaw);
        if (
          wantArtistNorm &&
          itemPubRaw &&
          !itemPubNorm.includes(wantArtistNorm) &&
          !artistNamesMatch(itemPubRaw, primaryArtist)
        ) {
          continue;
        }
        const artistMatches =
          !wantArtistNorm ||
          itemUserNorm.includes(wantArtistNorm) ||
          itemPubNorm.includes(wantArtistNorm) ||
          itemTitleNorm.includes(wantArtistNorm) ||
          (itemUserRaw && artistNamesMatch(itemUserRaw, primaryArtist)) ||
          (itemPubRaw && artistNamesMatch(itemPubRaw, primaryArtist));
        if (!artistMatches) continue;

        const durDiffSec =
          expectedDurationSec && expectedDurationSec > 60
            ? Math.abs(Math.round(durMs / 1000) - expectedDurationSec)
            : 0;
        if (expectedDurationSec && expectedDurationSec > 60 && durDiffSec > 12) {
          continue;
        }

        const trans = item.media?.transcodings ?? [];
        const prog = trans.find(
          (t) =>
            t.url &&
            !/\/preview\b/i.test(t.url) &&
            t.format?.protocol === 'progressive' &&
            /mpeg|mp4/i.test(t.format?.mime_type || ''),
        );
        const hls = trans.find(
          (t) =>
            t.url &&
            !/\/preview\b/i.test(t.url) &&
            t.format?.protocol === 'hls' &&
            !/encrypted/i.test(t.format?.mime_type || '') &&
            !/mpegurl/i.test(t.format?.mime_type || '') &&
            /mp4/i.test(t.format?.mime_type || ''),
        ) ?? trans.find(
          (t) =>
            t.url &&
            !/\/preview\b/i.test(t.url) &&
            t.format?.protocol === 'hls' &&
            !/encrypted/i.test(t.format?.mime_type || '') &&
            /mpeg/i.test(t.format?.mime_type || '') &&
            !/mpegurl/i.test(t.format?.mime_type || ''),
        );
        const chosen = prog ?? hls;
        if (!chosen?.url) continue;

        let score = 0;
        if (titleMatch.exact) score += 35;
        else score += 20;
        const userCompact = itemUserNorm.replace(/\s+/g, '');
        const artistCompact = wantArtistNorm.replace(/\s+/g, '');
        if (
          artistCompact &&
          (userCompact === artistCompact ||
            userCompact === `${artistCompact}official` ||
            userCompact === `${artistCompact}music`)
        ) {
          score += 32;
        } else if (itemUserNorm && wantArtistNorm && itemUserNorm.includes(wantArtistNorm)) {
          score += 10;
        }
        if (itemPubNorm && wantArtistNorm && itemPubNorm === wantArtistNorm) {
          score += 26;
        } else if (itemPubNorm && wantArtistNorm && itemPubNorm.includes(wantArtistNorm)) {
          score += 16;
        }
        const itemAlbumNorm = normalizeMatchKey(cleanLyricsTrackTitle(item.publisher_metadata?.album_title || '') || item.publisher_metadata?.album_title || '');
        if (wantAlbumNorm && itemAlbumNorm && (itemAlbumNorm === wantAlbumNorm || itemAlbumNorm.includes(wantAlbumNorm) || wantAlbumNorm.includes(itemAlbumNorm))) {
          score += 30;
        }
        if (chosen.format?.protocol === 'progressive') score += 8;
        if (expectedDurationSec && expectedDurationSec > 60) {
          if (durDiffSec <= 3) score += 30;
          else if (durDiffSec <= 7) score += 18;
          else score += 8;
        }

        const isHls = chosen.format?.protocol === 'hls';
        const isVerifiedOfficial = Boolean(
          item.user?.verified &&
            wantArtistNorm &&
            (itemUserNorm.includes(wantArtistNorm) ||
              itemPubNorm.includes(wantArtistNorm) ||
              (itemUserRaw && artistNamesMatch(itemUserRaw, primaryArtist))),
        );
        if (isVerifiedOfficial) score += 25;
        scored.push({
          score,
          trackId: `sc_${isHls ? 'hls_' : 'prog_'}${item.id || 'tr'}`,
          transcodingUrl: chosen.url,
          isHls,
          isVerifiedOfficial,
        });
      }

      scored.sort((a, b) => b.score - a.score);
      return expectedDurationSec && expectedDurationSec > 60
        ? scored.filter((s) => s.score >= 52)
        : scored;
    };

    let activeClientId = await getSoundCloudClientIdNative(false);
    if (!activeClientId) return [];

    const fetchScQuery = async (q: string): Promise<NativeScTrackItem[]> => {
      for (let attempt = 0; attempt < 2; attempt += 1) {
        if (!activeClientId) return [];
        const res = await httpRequestText(
          `https://api-v2.soundcloud.com/search/tracks?q=${encodeURIComponent(q)}&limit=35&client_id=${encodeURIComponent(activeClientId)}`,
          { headers: { 'User-Agent': UA_HEADER }, timeoutMs: 2800 },
        );
        if (res.status === 401 || res.status === 403) {
          activeClientId = await getSoundCloudClientIdNative(true);
          continue;
        }
        if (!res.ok || !res.text) return [];
        try {
          const parsed = JSON.parse(res.text) as { collection?: NativeScTrackItem[] };
          return parsed.collection ?? [];
        } catch {
          return [];
        }
      }
      return [];
    };

    const run = (async (): Promise<NativeAudioCandidate[]> => {
      try {
        let scored = scoreItems(await fetchScQuery(query));
        if (scored.length === 0 && primaryArtist) {
          scored = scoreItems(await fetchScQuery(cleanTitle));
        }

        const top = scored.slice(0, 4);
        if (!activeClientId) return [];
        const resolveTranscodingUrl = async (transcodingUrl: string): Promise<string | null> => {
          for (let attempt = 0; attempt < 2; attempt += 1) {
            if (!activeClientId) return null;
            const res = await httpRequestText(
              `${transcodingUrl}?client_id=${encodeURIComponent(activeClientId)}`,
              { headers: { 'User-Agent': UA_HEADER }, timeoutMs: 2600 },
            );
            if (res.status === 401 || res.status === 403) {
              activeClientId = await getSoundCloudClientIdNative(true);
              continue;
            }
            if (!res.ok || !res.text) return null;
            try {
              const uJson = JSON.parse(res.text) as { url?: string };
              if (!uJson?.url || /\/preview\b/i.test(uJson.url)) return null;
              return uJson.url;
            } catch {
              return null;
            }
          }
          return null;
        };
        const resolvedList = await Promise.all(
          top.map(async (cand): Promise<NativeAudioCandidate | null> => {
            const url = await resolveTranscodingUrl(cand.transcodingUrl);
            if (!url) return null;
            const isHls = cand.trackId.startsWith('sc_hls_');
            return {
              url,
              userAgent: 'Sonora/1.1',
              videoId: cand.trackId,
              source: 'soundcloud',
              format: isHls ? 'aac-hls' : 'mp3',
              bitrateKbps: isHls ? 160 : 128,
              qualityScore: isHls ? 16 : 14,
              ext: isHls ? 'm4a' : 'mp3',
              mimeType: isHls ? 'audio/mp4' : 'audio/mpeg',
              isVerifiedOfficial: cand.isVerifiedOfficial,
            };
          }),
        );
        const out = resolvedList.filter((x): x is NativeAudioCandidate => Boolean(x));

        if (out.length > 0) {
          nativeScCandidatesCache.set(cacheKey, { ts: Date.now(), candidates: out });
        }
        return out;
      } catch {
        return [];
      } finally {
        inflightScCandidates.delete(cacheKey);
      }
    })();

    inflightScCandidates.set(cacheKey, run);
    return run;
  } catch {
    inflightScCandidates.delete(cacheKey);
    return [];
  }
}

const nativeAudiusCandidatesCache = new Map<
  string,
  { ts: number; candidates: NativeAudioCandidate[] }
>();
const inflightAudiusCandidates = new Map<string, Promise<NativeAudioCandidate[]>>();

async function resolveAudiusCandidatesNative(
  title: string,
  artist: string,
  expectedDurationSec?: number,
  forceRefresh = false,
): Promise<NativeAudioCandidate[]> {
  if (!isNative() || !title.trim()) return [];
  const cleanTitle = cleanLyricsTrackTitle(title) || title;
  const primaryArtist =
    artist.split(/,|\bfeat\.?\b|\bft\.?\b|\s&\s|\sx\s/i)[0].trim() || artist;
  const wantLiveAud = /\b(live|directo|en\s+directo|en\s+vivo|ao\s+vivo|dal\s+vivo|concierto|en\s+concierto|in\s+concert|concert|unplugged|tiny\s+desk|bootleg|acustico|acoustic|sesion|session)\b/i.test(
    normalizeClassificationText(title),
  );
  const cacheKey = `${normalizeMatchKey(cleanTitle)}::${normalizeArtistKey(primaryArtist)}::${
    wantLiveAud ? 'live' : 'studio'
  }`;
  if (forceRefresh) {
    nativeAudiusCandidatesCache.delete(cacheKey);
  } else {
    const cached = nativeAudiusCandidatesCache.get(cacheKey);
    if (cached && Date.now() - cached.ts < 25 * 60 * 1000 && cached.candidates.length > 0) {
      return cached.candidates;
    }
    const inflight = inflightAudiusCandidates.get(cacheKey);
    if (inflight) return inflight;
  }

  const wantArtistNorm = normalizeMatchKey(primaryArtist);
  const query = primaryArtist ? `${primaryArtist} ${cleanTitle}` : cleanTitle;
  const audiusHosts = ['https://api.audius.co', 'https://discoveryprovider.audius.co'];

  const run = (async (): Promise<NativeAudioCandidate[]> => {
    try {

  for (const host of audiusHosts) {
    try {
      const json = await fetchJsonSafe<{
        data?: Array<{
          id?: string;
          title?: string;
          duration?: number;
          is_streamable?: boolean;
          is_downloadable?: boolean;
          orig_filename?: string;
          tags?: string;
          genre?: string;
          user?: { name?: string; handle?: string; is_verified?: boolean };
        }>;
      }>(
        `${host}/v1/tracks/search?query=${encodeURIComponent(query)}&limit=15`,
        { timeoutMs: 2200 },
      );

      if (!json?.data) continue;

      const scored: Array<{
        id: string;
        score: number;
        isDownloadable: boolean;
        origExt: string;
        isVerifiedOfficial: boolean;
      }> = [];
      for (const item of json.data) {
        const durSec = Number(item.duration || 0);
        if (!item.id || !item.title || item.is_streamable === false || durSec < 60 || durSec > 600) {
          continue;
        }
        if (hasUnwantedNativeFullVariant(title, item.title)) continue;
        if (
          item.user?.name &&
          (hasUnwantedNativeScVariant(title, item.user.name) ||
            hasSuspiciousUploaderName(primaryArtist, item.user.name))
        ) {
          continue;
        }
        if (item.tags && hasUnwantedNativeTagVariant(title, item.tags)) continue;
        if (item.orig_filename && NATIVE_MIDI_SYNTH_RE.test(item.orig_filename) && !NATIVE_MIDI_SYNTH_RE.test(title)) {
          continue;
        }
        if (item.orig_filename && NATIVE_LOW_QUALITY_RE.test(item.orig_filename)) continue;
        const stripped = stripEditorialBracketsNative(item.title) || item.title;
        const titleMatch = isStrictNativeTrackTitleMatch(
          cleanTitle,
          stripped,
          primaryArtist,
        );
        if (!titleMatch.matched) continue;

        const normTitle = normalizeMatchKey(item.title);
        const rawUser = item.user?.name || item.user?.handle || '';
        const normUser = normalizeMatchKey(rawUser);
        const artistOk =
          !wantArtistNorm ||
          normTitle.includes(wantArtistNorm) ||
          normUser.includes(wantArtistNorm) ||
          (rawUser && artistNamesMatch(rawUser, primaryArtist));
        if (!artistOk) continue;

        if (expectedDurationSec && expectedDurationSec > 60) {
          const diff = Math.abs(durSec - expectedDurationSec);
          if (diff > 12) continue;
        }

        const isVerifiedOfficial = Boolean(
          item.user?.is_verified &&
            wantArtistNorm &&
            (normUser.includes(wantArtistNorm) || (rawUser && artistNamesMatch(rawUser, primaryArtist))),
        );
        let score = titleMatch.exact ? 32 : 18;
        if (isVerifiedOfficial) score += 26;
        if (normUser && wantArtistNorm && normUser === wantArtistNorm) score += 26;
        else if (normUser && wantArtistNorm && normUser.includes(wantArtistNorm)) score += 14;
        if (isVerifiedOfficial && /\b(official|audio|original)\b/i.test(item.title)) score += 8;
        if (expectedDurationSec && expectedDurationSec > 60) {
          const diff = Math.abs(durSec - expectedDurationSec);
          score += Math.max(0, 20 - diff);
        }
        const origExt = (item.orig_filename || '').toLowerCase().match(/\.(flac|wav|m4a|alac|mp3|ogg|opus)$/)?.[1] || 'mp3';
        scored.push({
          id: item.id,
          score,
          isDownloadable: Boolean(item.is_downloadable),
          origExt,
          isVerifiedOfficial,
        });
      }

      scored.sort((a, b) => b.score - a.score);
      const out: NativeAudioCandidate[] = [];
      for (const cand of scored.slice(0, 3)) {
        if (cand.isDownloadable && (cand.origExt === 'flac' || cand.origExt === 'wav' || cand.origExt === 'alac' || cand.origExt === 'm4a')) {
          const fmt: NativeAudioCandidate['format'] =
            cand.origExt === 'flac' ? 'flac' : cand.origExt === 'wav' ? 'wav' : 'm4a';
          out.push({
            url: `${host}/v1/tracks/${encodeURIComponent(cand.id)}/download`,
            userAgent: 'Sonora/1.2',
            videoId: `aud_orig_${cand.id}`,
            source: 'audius',
            format: fmt,
            qualityScore: fmt === 'flac' || fmt === 'wav' ? 42 : 34,
            ext: fmt,
            mimeType: fmt === 'flac' ? 'audio/flac' : fmt === 'wav' ? 'audio/wav' : 'audio/mp4',
            isVerifiedOfficial: cand.isVerifiedOfficial,
          });
        }
        out.push({
          url: `${host}/v1/tracks/${encodeURIComponent(cand.id)}/stream`,
          userAgent: 'Sonora/1.2',
          videoId: `aud_${cand.id}`,
          source: 'audius',
          format: 'mp3',
          bitrateKbps: 320,
          qualityScore: 26,
          ext: 'mp3',
          mimeType: 'audio/mpeg',
          isVerifiedOfficial: cand.isVerifiedOfficial,
        });
      }

      if (out.length > 0) {
        nativeAudiusCandidatesCache.set(cacheKey, { ts: Date.now(), candidates: out });
      }
      return out;
    } catch {
      // Try next Audius host
    }
  }
      return [];
    } finally {
      inflightAudiusCandidates.delete(cacheKey);
    }
  })();

  inflightAudiusCandidates.set(cacheKey, run);
  return run;
}

const nativeIaCandidatesCache = new Map<
  string,
  { ts: number; candidates: NativeAudioCandidate[] }
>();
const inflightIaCandidates = new Map<string, Promise<NativeAudioCandidate[]>>();

const IA_JUNK_REGEX =
  /\b(audiobook|audio\s*book|podcast|radio\s*show|programa|especial|lecture|sermon|interview|entrevista|talk|news|commentary|spoken\s*word|chapter|capitulo|book|libro|comedy|standup|speech|discurso|webinar|course|curso|dj\s*set|mixtape|full\s*album|album\s*completo|compilation|greatest\s*hits|midi\s+collection|chiptune\s+archive|soundfont)\b/i;

const IA_FILE_BAD_REGEX =
  /\b(sample|preview|excerpt|clip|snippet|teaser|demo|loop|ringtone|karaoke|instrumental|acapella|a\s*cappella|commentary|intro|outro|skit|interview|entrevista|talk|spoken|chapter|midi|mid|8-?\s*bit|16-?\s*bit|chiptune|musescore|lilypond|timidity|fluidsynth|synthesia|cover|reddit|backing\s*track|minus\s*one)\b/i;

async function resolveInternetArchiveCandidatesNative(
  title: string,
  artist: string,
  expectedDurationSec?: number,
  forceRefresh = false,
): Promise<NativeAudioCandidate[]> {
  if (!isNative() || !title.trim()) return [];
  const cleanTitle = cleanLyricsTrackTitle(title) || title;
  const primaryArtist =
    artist.split(/,|\bfeat\.?\b|\bft\.?\b|\s&\s|\sx\s/i)[0].trim() || artist;
  const wantLiveIa = /\b(live|directo|en\s+directo|en\s+vivo|ao\s+vivo|dal\s+vivo|concierto|en\s+concierto|in\s+concert|concert|unplugged|tiny\s+desk|bootleg|acustico|acoustic|sesion|session)\b/i.test(
    normalizeClassificationText(title),
  );
  const cacheKey = `${normalizeMatchKey(cleanTitle)}::${normalizeArtistKey(primaryArtist)}::${
    wantLiveIa ? 'live' : 'studio'
  }`;
  if (forceRefresh) {
    nativeIaCandidatesCache.delete(cacheKey);
  } else {
    const cached = nativeIaCandidatesCache.get(cacheKey);
    if (cached && Date.now() - cached.ts < 30 * 60 * 1000) {
      return cached.candidates;
    }
    const inflight = inflightIaCandidates.get(cacheKey);
    if (inflight) return inflight;
  }

  const run = (async (): Promise<NativeAudioCandidate[]> => {
    try {
      const safeTitle = cleanTitle.replace(/["'()\\]/g, ' ').trim();
      const safeArtist = primaryArtist.replace(/["'()\\]/g, ' ').trim();
      const excl =
        '-collection:librivoxaudio -collection:podcasts -collection:spokenword -collection:audio_bookspoetry -collection:radioprograms -collection:oldtimeradio -collection:newsandpublicaffairs -collection:audio_religion -collection:etree -collection:Live_Music -collection:audio_tech -collection:music_live -collection:78rpm -collection:GeorgeBlood -collection:midi -collection:chiptunes';
      const searchIa = async (queryExpr: string) => {
        const searchUrl = `https://archive.org/advancedsearch.php?q=${encodeURIComponent(
          queryExpr,
        )}&fl[]=identifier&fl[]=title&fl[]=creator&fl[]=subject&fl[]=collection&fl[]=downloads&rows=10&output=json`;
        const json = await fetchJsonSafe<{
          response?: {
            docs?: Array<{
              identifier?: string;
              title?: string;
              creator?: string | string[];
              subject?: string | string[];
              collection?: string | string[];
              downloads?: number;
            }>;
          };
        }>(searchUrl, { timeoutMs: 2800 });
        return json?.response?.docs ?? [];
      };

      const strictQuery = safeArtist
        ? `mediatype:audio AND ("${safeTitle}") AND ("${safeArtist}") ${excl}`
        : `mediatype:audio AND ("${safeTitle}") ${excl}`;
      const docs = await searchIa(strictQuery);
      if (docs.length === 0) {
        nativeIaCandidatesCache.set(cacheKey, { ts: Date.now(), candidates: [] });
        return [];
      }

      const wantArtistNorm = normalizeMatchKey(primaryArtist);
      const filteredIds = docs
        .filter((doc) => {
          if (!doc.identifier) return false;
          const creatorStr = Array.isArray(doc.creator) ? doc.creator.join(' ') : doc.creator || '';
          const subjStr = Array.isArray(doc.subject) ? doc.subject.join(' ') : doc.subject || '';
          const colStr = Array.isArray(doc.collection) ? doc.collection.join(' ') : doc.collection || '';
          const metaBlob = `${doc.title || ''} ${creatorStr} ${subjStr} ${colStr}`;
          if (IA_JUNK_REGEX.test(metaBlob)) return false;
          if (!wantLiveIa && /\b(etree|live\s*music\s*archive|live_music|music_live)\b/i.test(colStr)) {
            return false;
          }
          if (
            !wantLiveIa &&
            hasUnwantedNativeFullVariant(title, `${doc.title || ''} ${subjStr} ${colStr}`)
          ) {
            return false;
          }
          if (wantArtistNorm) {
            const hayNorm = normalizeMatchKey(`${doc.title || ''} ${creatorStr}`);
            if (!hayNorm.includes(wantArtistNorm) && !(creatorStr && artistNamesMatch(creatorStr, primaryArtist))) {
              return false;
            }
          }
          return true;
        })
        .sort((a, b) => Number(b.downloads || 0) - Number(a.downloads || 0))
        .slice(0, 4)
        .map((d) => d.identifier as string);

      if (filteredIds.length === 0) {
        nativeIaCandidatesCache.set(cacheKey, { ts: Date.now(), candidates: [] });
        return [];
      }

      const metadataResults = await Promise.all(
        filteredIds.map(async (id) => {
          const meta = await fetchJsonSafe<{
            metadata?: {
              title?: string;
              creator?: string | string[];
              subject?: string | string[];
              collection?: string | string[];
              mediatype?: string;
            };
            files?: Array<{
              name?: string;
              title?: string;
              artist?: string;
              format?: string;
              length?: string | number;
              size?: string | number;
              source?: string;
            }>;
          }>(`https://archive.org/metadata/${encodeURIComponent(id)}`, { timeoutMs: 2600 });
          return { id, meta };
        }),
      );

      const candidates: Array<{ score: number; cand: NativeAudioCandidate }> = [];
      for (const { id, meta } of metadataResults) {
        if (!meta?.files?.length) continue;
        const itemTitle = meta.metadata?.title || '';
        const itemCreator = Array.isArray(meta.metadata?.creator)
          ? meta.metadata.creator.join(' ')
          : meta.metadata?.creator || '';
        const itemSubj = Array.isArray(meta.metadata?.subject)
          ? meta.metadata.subject.join(' ')
          : meta.metadata?.subject || '';
        const itemCol = Array.isArray(meta.metadata?.collection)
          ? meta.metadata.collection.join(' ')
          : meta.metadata?.collection || '';
        if (IA_JUNK_REGEX.test(`${itemTitle} ${itemCreator} ${itemSubj} ${itemCol}`)) continue;
        if (!wantLiveIa && /\b(etree|live\s*music\s*archive|live_music|music_live)\b/i.test(itemCol)) {
          continue;
        }
        if (
          !wantLiveIa &&
          hasUnwantedNativeFullVariant(title, `${itemTitle} ${itemSubj} ${itemCol}`)
        ) {
          continue;
        }

        for (const f of meta.files) {
          if (!f.name || f.name.startsWith('__') || f.name.includes('_spectrogram')) continue;
          const lowerName = f.name.toLowerCase();
          const extMatch = lowerName.match(/\.(flac|wav|m4a|alac|mp3|ogg|opus|aac)$/);
          if (!extMatch) continue;
          const rawExt = extMatch[1];

          const fileTitle = (f.title || f.name.split('/').pop()?.replace(/\.[^.]+$/, '') || '').replace(/[_-]+/g, ' ');
          const filePathNorm = f.name.replace(/[_/.-]+/g, ' ');
          if (IA_FILE_BAD_REGEX.test(fileTitle) && !IA_FILE_BAD_REGEX.test(title)) continue;
          if (
            !wantLiveIa &&
            (hasUnwantedNativeFullVariant(title, fileTitle) ||
              hasUnwantedNativeFullVariant(title, filePathNorm))
          ) {
            continue;
          }

          const titleMatch = isStrictNativeTrackTitleMatch(
            cleanTitle,
            fileTitle,
            primaryArtist,
          );
          if (!titleMatch.matched) continue;

          const fileArtist = f.artist || itemCreator || '';
          const normFileArtist = normalizeMatchKey(fileArtist);
          const normFileTitle = normalizeMatchKey(fileTitle);
          if (
            wantArtistNorm &&
            !normFileArtist.includes(wantArtistNorm) &&
            !normFileTitle.includes(wantArtistNorm) &&
            !(fileArtist && artistNamesMatch(fileArtist, primaryArtist))
          ) {
            continue;
          }

          let durSec = 0;
          if (typeof f.length === 'number') durSec = f.length;
          else if (typeof f.length === 'string') {
            if (f.length.includes(':')) durSec = parseDurationTextToSec(f.length) ?? 0;
            else durSec = parseFloat(f.length) || 0;
          }
          if (durSec < 60 || durSec > 600) continue;
          if (expectedDurationSec && expectedDurationSec > 60 && Math.abs(durSec - expectedDurationSec) > 12) {
            continue;
          }

          const sizeBytes = Number(f.size || 0);
          const estBitrate =
            sizeBytes > 0 && durSec > 0 ? Math.round((sizeBytes * 8) / (durSec * 1000)) : 0;

          let format: NativeAudioCandidate['format'] = 'unknown';
          let ext = rawExt;
          let mimeType = 'audio/mpeg';
          let qScore = 0;
          if (rawExt === 'flac') {
            format = 'flac';
            ext = 'flac';
            mimeType = 'audio/flac';
            qScore = 42;
          } else if (rawExt === 'wav') {
            format = 'wav';
            ext = 'wav';
            mimeType = 'audio/wav';
            qScore = 42;
          } else if (rawExt === 'm4a' || rawExt === 'alac' || rawExt === 'aac') {
            format = 'm4a';
            ext = 'm4a';
            mimeType = 'audio/mp4';
            qScore = rawExt === 'alac' || estBitrate >= 256 ? 34 : 30;
          } else if (rawExt === 'mp3') {
            format = 'mp3';
            ext = 'mp3';
            mimeType = 'audio/mpeg';
            if (estBitrate >= 256) qScore = 26;
            else if (estBitrate >= 192) qScore = 18;
            else if (estBitrate >= 128) qScore = 14;
            else qScore = 4;
          } else if (rawExt === 'ogg' || rawExt === 'opus') {
            format = rawExt === 'opus' ? 'opus' : 'ogg';
            ext = rawExt;
            mimeType = 'audio/ogg';
            qScore = estBitrate >= 160 ? 18 : 14;
          }

          let score = qScore;
          if (titleMatch.exact) score += 32;
          else score += 12;
          if (normFileArtist && wantArtistNorm && normFileArtist.includes(wantArtistNorm)) score += 14;
          if (f.source === 'original') score += 6;
          if (expectedDurationSec && expectedDurationSec > 60) {
            const diff = Math.abs(durSec - expectedDurationSec);
            score += Math.max(0, 18 - diff);
          }

          const encodedPath = f.name
            .split('/')
            .map((seg) => encodeURIComponent(seg))
            .join('/');
          const safeVid = sanitizeSafeId(`${id}_${rawExt}_${f.name}`, `ia_${format}`);
          candidates.push({
            score,
            cand: {
              url: `https://archive.org/download/${encodeURIComponent(id)}/${encodedPath}`,
              userAgent: 'Sonora/1.1',
              videoId: `ia_${format}_${safeVid}`,
              source: 'internet-archive',
              format,
              bitrateKbps: estBitrate > 0 ? estBitrate : undefined,
              qualityScore: qScore,
              durationSec: Math.round(durSec),
              ext,
              mimeType,
            },
          });
        }
      }

      candidates.sort((a, b) => b.score - a.score);
      const seenUrl = new Set<string>();
      const out: NativeAudioCandidate[] = [];
      for (const item of candidates) {
        if (!seenUrl.has(item.cand.url)) {
          seenUrl.add(item.cand.url);
          out.push(item.cand);
        }
        if (out.length >= 4) break;
      }

      nativeIaCandidatesCache.set(cacheKey, { ts: Date.now(), candidates: out });
      return out;
    } catch {
      return [];
    } finally {
      inflightIaCandidates.delete(cacheKey);
    }
  })();

  inflightIaCandidates.set(cacheKey, run);
  return run;
}

const nativePeerTubeCache = new Map<string, { ts: number; candidates: NativeAudioCandidate[] }>();
const nativeBandcampCache = new Map<string, { ts: number; candidates: NativeAudioCandidate[] }>();
const nativeFunkwhaleCache = new Map<string, { ts: number; candidates: NativeAudioCandidate[] }>();
const nativeWikimediaCache = new Map<string, { ts: number; candidates: NativeAudioCandidate[] }>();

function decodeHtmlAttrsSimple(raw: string): string {
  return raw
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
}

function isWantLiveTrack(rawTitle: string): boolean {
  return /\b(live|directo|en\s+directo|en\s+vivo|ao\s+vivo|dal\s+vivo|concierto|en\s+concierto|in\s+concert|concert|unplugged|mtv\s+unplugged|tiny\s+desk|bootleg|acustico|acustica|acoustic|sesion|sesiones|session|sessions|kexp|bbc\s+sessions?)\b/i.test(
    normalizeClassificationText(rawTitle),
  );
}

async function resolvePeerTubeCandidatesNative(
  title: string,
  artist: string,
  expectedDurationSec?: number,
  forceRefresh = false,
): Promise<NativeAudioCandidate[]> {
  if (!isNative() || !title.trim()) return [];
  const cleanTitle = cleanLyricsTrackTitle(title) || title;
  const primaryArtist = artist.split(/,|\bfeat\.?\b|\bft\.?\b|\s&\s|\sx\s/i)[0].trim() || artist;
  const wantLive = isWantLiveTrack(title);
  const cacheKey = `${normalizeMatchKey(cleanTitle)}::${normalizeArtistKey(primaryArtist)}::${wantLive ? 'live' : 'studio'}`;
  if (!forceRefresh) {
    const c = nativePeerTubeCache.get(cacheKey);
    if (c && Date.now() - c.ts < 25 * 60 * 1000) return c.candidates;
  }
  try {
    const query = primaryArtist ? `${primaryArtist} ${cleanTitle}` : cleanTitle;
    const json = await fetchJsonSafe<{
      data?: Array<{
        uuid?: string;
        name?: string;
        duration?: number;
        category?: { id?: number; label?: string };
        channel?: { displayName?: string };
        account?: { host?: string };
      }>;
    }>(
      `https://sepiasearch.org/api/v1/search/videos?search=${encodeURIComponent(query)}&count=12`,
      { timeoutMs: 2600 },
    );
    const wantArtistNorm = normalizeMatchKey(primaryArtist);
    const picked = (json?.data ?? [])
      .filter((v) => {
        const dur = Number(v.duration || 0);
        if (!v.uuid || !v.account?.host || !v.name || dur < 55 || dur > 600) return false;
        if (hasUnwantedNativeFullVariant(title, v.name)) return false;
        if (v.channel?.displayName && hasUnwantedNativeScVariant(title, v.channel.displayName)) {
          return false;
        }
        const tm = isStrictNativeTrackTitleMatch(cleanTitle, v.name, primaryArtist);
        if (!tm.matched) return false;
        const normName = normalizeMatchKey(v.name);
        const chRaw = v.channel?.displayName || '';
        const normCh = normalizeMatchKey(chRaw);
        if (
          wantArtistNorm &&
          !normName.includes(wantArtistNorm) &&
          !normCh.includes(wantArtistNorm) &&
          !(chRaw && artistNamesMatch(chRaw, primaryArtist))
        ) {
          return false;
        }
        if (expectedDurationSec && expectedDurationSec > 60 && Math.abs(dur - expectedDurationSec) > 12) {
          return false;
        }
        return true;
      })
      .slice(0, 3);

    const out: NativeAudioCandidate[] = [];
    await Promise.all(
      picked.map(async (v) => {
        const host = v.account!.host!;
        const det = await fetchJsonSafe<{
          files?: Array<{
            fileUrl?: string;
            fileDownloadUrl?: string;
            size?: number;
            resolution?: { id?: number; label?: string };
          }>;
          streamingPlaylists?: Array<{
            playlistUrl?: string;
            files?: Array<{
              fileUrl?: string;
              fileDownloadUrl?: string;
              size?: number;
              resolution?: { id?: number; label?: string };
            }>;
          }>;
        }>(`https://${host}/api/v1/videos/${encodeURIComponent(v.uuid!)}`, { timeoutMs: 2600 });
        if (!det) return;
        const dur = Number(v.duration || 0);
        const allFiles = [
          ...(det.files ?? []),
          ...(det.streamingPlaylists ?? []).flatMap((p) => p.files ?? []),
        ].filter((f) => (f.fileDownloadUrl || f.fileUrl || '').startsWith('https://'));

        const audioOnly = allFiles.find((f) => (f.resolution?.id ?? 999) === 0);
        if (audioOnly) {
          const u = audioOnly.fileDownloadUrl || audioOnly.fileUrl!;
          const br = audioOnly.size && dur > 0 ? Math.round((audioOnly.size * 8) / (dur * 1000)) : 192;
          out.push({
            url: u,
            userAgent: 'Sonora/1.2',
            videoId: `pt_aud_${v.uuid}`,
            source: 'peertube',
            format: 'mp4',
            bitrateKbps: br,
            qualityScore: br >= 192 ? 22 : 16,
            durationSec: dur,
            ext: 'mp4',
            mimeType: 'audio/mp4',
          });
          return;
        }
        const sortedFiles = allFiles.sort((a, b) => (a.resolution?.id ?? 999) - (b.resolution?.id ?? 999));
        if (sortedFiles[0]) {
          const u = sortedFiles[0].fileDownloadUrl || sortedFiles[0].fileUrl!;
          out.push({
            url: u,
            userAgent: 'Sonora/1.2',
            videoId: `pt_mp4_${v.uuid}`,
            source: 'peertube',
            format: 'mp4',
            qualityScore: 12,
            durationSec: dur,
            ext: 'mp4',
            mimeType: 'video/mp4',
          });
          return;
        }
        const hlsUrl = det.streamingPlaylists?.find((p) => p.playlistUrl?.startsWith('https://'))?.playlistUrl;
        if (hlsUrl) {
          out.push({
            url: hlsUrl,
            userAgent: 'Sonora/1.2',
            videoId: `pt_hls_${v.uuid}`,
            source: 'peertube',
            format: 'aac-hls',
            qualityScore: 10,
            durationSec: dur,
            ext: 'm3u8',
            mimeType: 'application/vnd.apple.mpegurl',
          });
        }
      }),
    );

    nativePeerTubeCache.set(cacheKey, { ts: Date.now(), candidates: out });
    return out;
  } catch {
    return [];
  }
}

async function resolveBandcampCandidatesNative(
  title: string,
  artist: string,
  expectedDurationSec?: number,
  forceRefresh = false,
): Promise<NativeAudioCandidate[]> {
  if (!isNative() || !title.trim()) return [];
  const cleanTitle = cleanLyricsTrackTitle(title) || title;
  const primaryArtist = artist.split(/,|\bfeat\.?\b|\bft\.?\b|\s&\s|\sx\s/i)[0].trim() || artist;
  const wantLive = isWantLiveTrack(title);
  const cacheKey = `${normalizeMatchKey(cleanTitle)}::${normalizeArtistKey(primaryArtist)}::${wantLive ? 'live' : 'studio'}`;
  if (!forceRefresh) {
    const c = nativeBandcampCache.get(cacheKey);
    if (c && Date.now() - c.ts < 30 * 60 * 1000) return c.candidates;
  }
  try {
    const query = primaryArtist ? `${primaryArtist} ${cleanTitle}` : cleanTitle;
    const searchRes = await httpRequestText('https://bandcamp.com/api/bcsearch_public_api/1/autocomplete_elastic', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': 'SonoraMusicApp/1.2' },
      body: JSON.stringify({ search_text: query, search_filter: 't', full_page: false, fan_id: null }),
      timeoutMs: 2600,
    });
    if (!searchRes.ok || !searchRes.text) return [];
    const parsed = JSON.parse(searchRes.text) as {
      auto?: {
        results?: Array<{
          type?: string;
          id?: number;
          name?: string;
          band_name?: string;
          item_url_path?: string;
        }>;
      };
    };
    const wantArtistNorm = normalizeMatchKey(primaryArtist);
    const hits = (parsed.auto?.results ?? [])
      .filter((r) => {
        if (r.type !== 't' || !r.item_url_path || !r.name) return false;
        if (!/^https:\/\/[a-z0-9.-]+\.bandcamp\.com\/track\//i.test(r.item_url_path)) return false;
        if (hasUnwantedNativeFullVariant(title, r.name)) return false;
        if (r.band_name && hasUnwantedNativeScVariant(title, r.band_name)) return false;
        const tm = isStrictNativeTrackTitleMatch(cleanTitle, r.name, primaryArtist);
        if (!tm.matched) return false;
        if (wantArtistNorm) {
          if (!r.band_name) return false;
          const bn = normalizeMatchKey(r.band_name);
          if (!bn.includes(wantArtistNorm) && !artistNamesMatch(r.band_name, primaryArtist)) return false;
        }
        return true;
      })
      .slice(0, 2);

    const out: NativeAudioCandidate[] = [];
    for (const hit of hits) {
      const page = await httpRequestText(hit.item_url_path!, {
        headers: { 'User-Agent': 'SonoraMusicApp/1.2' },
        timeoutMs: 2800,
      });
      if (!page.ok || !page.text) continue;
      const m = page.text.match(/data-tralbum="([^"]+)"/);
      if (!m?.[1]) continue;
      try {
        const tralbum = JSON.parse(decodeHtmlAttrsSimple(m[1])) as {
          trackinfo?: Array<{
            title?: string;
            duration?: number;
            file?: Record<string, string | undefined>;
          }>;
        };
        const ti = tralbum.trackinfo?.[0];
        const streamUrl = ti?.file?.['mp3-128'] || ti?.file?.['mp3-v0'] || Object.values(ti?.file ?? {}).find((u) => typeof u === 'string' && u.startsWith('https://'));
        const durSec = Math.round(Number(ti?.duration || 0));
        if (!streamUrl || !streamUrl.startsWith('https://') || durSec < 55 || durSec > 600) continue;
        if (expectedDurationSec && expectedDurationSec > 60 && Math.abs(durSec - expectedDurationSec) > 12) continue;
        out.push({
          url: streamUrl,
          userAgent: 'Sonora/1.2',
          videoId: `bc_${hit.id || 'tr'}`,
          source: 'bandcamp',
          format: 'mp3',
          bitrateKbps: 128,
          qualityScore: 14,
          durationSec: durSec,
          ext: 'mp3',
          mimeType: 'audio/mpeg',
        });
      } catch {
        // Ignore malformed tralbum
      }
    }
    nativeBandcampCache.set(cacheKey, { ts: Date.now(), candidates: out });
    return out;
  } catch {
    return [];
  }
}

async function resolveFunkwhaleCandidatesNative(
  title: string,
  artist: string,
  expectedDurationSec?: number,
  forceRefresh = false,
): Promise<NativeAudioCandidate[]> {
  if (!isNative() || !title.trim()) return [];
  const cleanTitle = cleanLyricsTrackTitle(title) || title;
  const primaryArtist = artist.split(/,|\bfeat\.?\b|\bft\.?\b|\s&\s|\sx\s/i)[0].trim() || artist;
  const wantLive = isWantLiveTrack(title);
  const cacheKey = `${normalizeMatchKey(cleanTitle)}::${normalizeArtistKey(primaryArtist)}::${wantLive ? 'live' : 'studio'}`;
  if (!forceRefresh) {
    const c = nativeFunkwhaleCache.get(cacheKey);
    if (c && Date.now() - c.ts < 30 * 60 * 1000) return c.candidates;
  }
  const hosts = ['https://tanukitunes.com'];
  const wantArtistNorm = normalizeMatchKey(primaryArtist);
  const out: NativeAudioCandidate[] = [];
  for (const host of hosts) {
    try {
      const json = await fetchJsonSafe<{
        results?: Array<{
          title?: string;
          artist?: { name?: string };
          listen_url?: string;
          uploads?: Array<{
            uuid?: string;
            listen_url?: string;
            duration?: number;
            bitrate?: number;
            mimetype?: string;
            extension?: string;
          }>;
        }>;
      }>(
        `${host}/api/v1/tracks/?q=${encodeURIComponent(primaryArtist ? `${primaryArtist} ${cleanTitle}` : cleanTitle)}&playable=true&page_size=8`,
        { timeoutMs: 2600 },
      );
      for (const tr of json?.results ?? []) {
        if (!tr.title || !tr.uploads?.length) continue;
        if (hasUnwantedNativeFullVariant(title, tr.title)) continue;
        if (tr.artist?.name && hasUnwantedNativeScVariant(title, tr.artist.name)) continue;
        const tm = isStrictNativeTrackTitleMatch(cleanTitle, tr.title, primaryArtist);
        if (!tm.matched) continue;
        const artistName = tr.artist?.name || '';
        if (wantArtistNorm && !normalizeMatchKey(artistName).includes(wantArtistNorm) && !(artistName && artistNamesMatch(artistName, primaryArtist))) {
          continue;
        }
        for (const u of tr.uploads) {
          const durSec = Math.round(Number(u.duration || 0));
          if (durSec < 55 || durSec > 600) continue;
          if (expectedDurationSec && expectedDurationSec > 60 && Math.abs(durSec - expectedDurationSec) > 12) continue;
          const lu = u.listen_url || tr.listen_url || '';
          if (!lu) continue;
          const fullUrl = lu.startsWith('http') ? lu : `${host}${lu}`;
          const ext = (u.extension || 'mp3').toLowerCase().replace(/[^a-z0-9]/g, '');
          const kbps = Math.round((u.bitrate || 0) / 1000);
          let format: NativeAudioCandidate['format'] = 'mp3';
          let qScore = 14;
          if (ext === 'flac' || /flac/i.test(u.mimetype || '')) {
            format = 'flac';
            qScore = 42;
          } else if (ext === 'wav' || /wav/i.test(u.mimetype || '')) {
            format = 'wav';
            qScore = 42;
          } else if (ext === 'm4a' || ext === 'alac' || /mp4|aac/i.test(u.mimetype || '')) {
            format = 'm4a';
            qScore = kbps >= 256 ? 34 : 30;
          } else if (ext === 'ogg' || ext === 'opus' || /ogg|opus/i.test(u.mimetype || '')) {
            format = ext === 'opus' ? 'opus' : 'ogg';
            qScore = kbps >= 160 ? 18 : 14;
          } else {
            format = 'mp3';
            qScore = kbps >= 256 ? 26 : kbps >= 192 ? 18 : kbps >= 128 ? 14 : 4;
          }
          out.push({
            url: fullUrl,
            userAgent: 'Sonora/1.2',
            videoId: `fw_${u.uuid || 'tr'}`,
            source: 'funkwhale',
            format,
            bitrateKbps: kbps > 0 ? kbps : undefined,
            qualityScore: qScore,
            durationSec: durSec,
            ext: ext || 'mp3',
            mimeType: u.mimetype || 'audio/mpeg',
          });
        }
      }
    } catch {
      // Ignore host error
    }
  }
  nativeFunkwhaleCache.set(cacheKey, { ts: Date.now(), candidates: out });
  return out;
}

async function resolveWikimediaCandidatesNative(
  title: string,
  artist: string,
  expectedDurationSec?: number,
  forceRefresh = false,
): Promise<NativeAudioCandidate[]> {
  if (!isNative() || !title.trim()) return [];
  const cleanTitle = cleanLyricsTrackTitle(title) || title;
  const primaryArtist = artist.split(/,|\bfeat\.?\b|\bft\.?\b|\s&\s|\sx\s/i)[0].trim() || artist;
  const wantLive = isWantLiveTrack(title);
  const cacheKey = `${normalizeMatchKey(cleanTitle)}::${normalizeArtistKey(primaryArtist)}::${wantLive ? 'live' : 'studio'}`;
  if (!forceRefresh) {
    const c = nativeWikimediaCache.get(cacheKey);
    if (c && Date.now() - c.ts < 30 * 60 * 1000) return c.candidates;
  }
  try {
    const q = `filetype:audio ${primaryArtist ? `${primaryArtist} ` : ''}${cleanTitle}`;
    const json = await fetchJsonSafe<{
      query?: {
        pages?: Record<
          string,
          {
            pageid?: number;
            title?: string;
            imageinfo?: Array<{
              url?: string;
              mime?: string;
              size?: number;
              duration?: number;
              metadata?: Array<{ name?: string; value?: unknown }>;
              extmetadata?: Record<string, { value?: string }>;
            }>;
          }
        >;
      };
    }>(
      `https://commons.wikimedia.org/w/api.php?action=query&generator=search&gsrnamespace=6&gsrsearch=${encodeURIComponent(q)}&gsrlimit=6&prop=imageinfo&iiprop=url|mime|size|metadata|extmetadata&format=json`,
      {
        headers: { 'User-Agent': 'SonoraPlayer/1.2 (https://github.com/LordDrackmatt/Sonora)' },
        timeoutMs: 2600,
      },
    );
    const out: NativeAudioCandidate[] = [];
    const wantArtistNorm = normalizeMatchKey(primaryArtist);
    for (const page of Object.values(json?.query?.pages ?? {})) {
      const info = page.imageinfo?.[0];
      if (!info?.url || !info.url.startsWith('https://')) continue;
      const rawTitle = (page.title || '').replace(/^File:/i, '').replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ');
      const descBlob = `${rawTitle} ${info.extmetadata?.ImageDescription?.value || ''} ${info.extmetadata?.ObjectName?.value || ''} ${info.extmetadata?.Categories?.value || ''} ${info.extmetadata?.Artist?.value || ''}`;
      if (NATIVE_MIDI_SYNTH_RE.test(descBlob) && !NATIVE_MIDI_SYNTH_RE.test(title)) continue;
      if (hasUnwantedNativeFullVariant(title, descBlob)) continue;
      const tm = isStrictNativeTrackTitleMatch(cleanTitle, rawTitle, primaryArtist);
      if (!tm.matched) continue;
      if (wantArtistNorm && !normalizeMatchKey(rawTitle).includes(wantArtistNorm)) continue;
      const mime = (info.mime || '').toLowerCase();
      if (!mime.startsWith('audio/') && mime !== 'application/ogg') continue;
      if (/midi/i.test(mime)) continue;
      let durSec = Number(info.duration || 0);
      if (!(durSec > 0) && Array.isArray(info.metadata)) {
        const lenEntry = info.metadata.find((m) => m.name === 'length' || m.name === 'duration');
        if (lenEntry?.value != null) durSec = Number(lenEntry.value) || 0;
      }
      if (expectedDurationSec && expectedDurationSec > 45) {
        if (!(durSec > 0) || Math.abs(durSec - expectedDurationSec) > 15) continue;
      }
      const extMatch = info.url.toLowerCase().match(/\.(flac|wav|ogg|opus|mp3|m4a)$/);
      const ext = extMatch?.[1] || 'ogg';
      let format: NativeAudioCandidate['format'] = 'ogg';
      let qScore = 16;
      if (ext === 'flac' || mime.includes('flac')) {
        format = 'flac';
        qScore = 42;
      } else if (ext === 'wav' || mime.includes('wav')) {
        format = 'wav';
        qScore = 42;
      } else if (ext === 'mp3' || mime.includes('mpeg')) {
        format = 'mp3';
        qScore = 18;
      } else if (ext === 'opus' || mime.includes('opus')) {
        format = 'opus';
        qScore = 18;
      } else if (ext === 'm4a') {
        format = 'm4a';
        qScore = 30;
      }
      out.push({
        url: info.url,
        userAgent: 'SonoraPlayer/1.2 (https://github.com/LordDrackmatt/Sonora)',
        videoId: `wm_${page.pageid || 'file'}`,
        source: 'wikimedia',
        format,
        qualityScore: qScore,
        durationSec: durSec > 0 ? Math.round(durSec) : undefined,
        ext,
        mimeType: mime,
      });
    }
    nativeWikimediaCache.set(cacheKey, { ts: Date.now(), candidates: out });
    return out;
  } catch {
    return [];
  }
}

function sortCandidatesByQuality(list: NativeAudioCandidate[]): NativeAudioCandidate[] {
  const seen = new Set<string>();
  const unique: NativeAudioCandidate[] = [];
  for (const c of list) {
    if (c?.url && !seen.has(c.url)) {
      seen.add(c.url);
      unique.push(c);
    }
  }
  return unique.sort((a, b) => {
    const aHls = a.videoId.startsWith('sc_hls_') || a.videoId.startsWith('pt_hls_') ? 1 : 0;
    const bHls = b.videoId.startsWith('sc_hls_') || b.videoId.startsWith('pt_hls_') ? 1 : 0;
    if (aHls !== bHls) return aHls - bHls;
    return (b.qualityScore ?? 12) - (a.qualityScore ?? 12);
  });
}

const nativeOdyseeCache = new Map<string, { ts: number; candidates: NativeAudioCandidate[] }>();
const nativeDailymotionCache = new Map<string, { ts: number; candidates: NativeAudioCandidate[] }>();

async function resolveOdyseeCandidatesNative(
  title: string,
  artist: string,
  expectedDurationSec?: number,
  forceRefresh = false,
  album?: string,
): Promise<NativeAudioCandidate[]> {
  if (!isNative() || !title.trim()) return [];
  const cleanTitle = cleanLyricsTrackTitle(title) || title;
  const cleanAlbum = cleanExpectedAlbumNative(album);
  const wantAlbumNorm = normalizeMatchKey(cleanAlbum);
  const primaryArtist = artist.split(/,|\bfeat\.?\b|\bft\.?\b|\s&\s|\sx\s/i)[0].trim() || artist;
  const wantLive = isWantLiveTrack(`${title} ${album || ''}`);
  const wantTitleNorm = normalizeMatchKey(cleanTitle);
  const wantArtistNorm = normalizeMatchKey(primaryArtist);
  const cacheKey = `${wantTitleNorm}::${normalizeArtistKey(primaryArtist)}::${wantAlbumNorm}::${wantLive ? 'live' : 'studio'}`;
  if (!forceRefresh) {
    const c = nativeOdyseeCache.get(cacheKey);
    if (c && Date.now() - c.ts < 20 * 60 * 1000) return c.candidates;
  }
  try {
    const q = primaryArtist ? `${primaryArtist} ${cleanTitle}` : cleanTitle;
    const searchRes = await httpRequestText(
      `https://lighthouse.odysee.tv/search?s=${encodeURIComponent(q)}&size=8&free_only=true`,
      { headers: { 'User-Agent': UA_HEADER }, timeoutMs: 2600 },
    );
    if (!searchRes.ok || !searchRes.text) return [];
    const hits = JSON.parse(searchRes.text) as Array<{ name?: string; claimId?: string }>;
    const uris = hits
      .filter((h) => h.name && h.claimId && /^[a-f0-9]{40}$/i.test(h.claimId))
      .slice(0, 8)
      .map((h) => `lbry://${h.name}#${h.claimId}`);
    if (uris.length === 0) {
      nativeOdyseeCache.set(cacheKey, { ts: Date.now(), candidates: [] });
      return [];
    }
    const resolveRes = await httpRequestText('https://api.na-backend.odysee.com/api/v1/proxy', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': UA_HEADER },
      body: JSON.stringify({ method: 'resolve', params: { urls: uris } }),
      timeoutMs: 3000,
    });
    if (!resolveRes.ok || !resolveRes.text) return [];
    const parsed = JSON.parse(resolveRes.text) as {
      result?: Record<
        string,
        {
          name?: string;
          claim_id?: string;
          signing_channel?: { name?: string };
          value?: {
            title?: string;
            description?: string;
            audio?: { duration?: number };
            video?: { duration?: number };
            source?: { media_type?: string };
          };
        }
      >;
    };
    const scored: Array<{ name: string; claimId: string; durSec: number; score: number; isAudio: boolean }> = [];
    for (const item of Object.values(parsed.result ?? {})) {
      const name = item?.name;
      const claimId = item?.claim_id;
      const v = item?.value;
      if (!name || !claimId || !v?.title || !v.source) continue;
      const mediaType = (v.source.media_type || '').toLowerCase();
      if (!/^(audio\/|video\/mp4|video\/webm)/.test(mediaType)) continue;
      if (/midi|x-midi/.test(mediaType)) continue;
      const durSec = Math.round(Number(v.audio?.duration || v.video?.duration || 0));
      if (durSec < 55 || durSec > 600) continue;
      const itemTitle = v.title;
      const desc = (v.description || '').slice(0, 400);
      const chName = item.signing_channel?.name || '';
      if (hasUnwantedNativeFullVariant(`${title} ${cleanAlbum}`, `${itemTitle} ${name.replace(/-/g, ' ')}`)) continue;
      if (!wantLive && /\b(totp|top\s+of\s+the\s+pops|full\s+album|album\s+completo|hd\s+concert|dvd|tv\s+show)\b/i.test(`${itemTitle} ${name}`)) continue;
      if (chName && hasUnwantedNativeScVariant(title, chName)) continue;

      const strippedTitle = itemTitle
        .replace(/^\s*[^–—-]+?\s*[–—-]\s+/, (m) => {
          const left = normalizeMatchKey(m.replace(/[–—-]+/g, ''));
          return wantArtistNorm && left && (left.includes(wantArtistNorm) || wantArtistNorm.includes(left))
            ? ''
            : m;
        })
        .replace(/\(\s*(?:19|20)\d{2}\s*\)/g, '')
        .replace(/\b(?:official\s+(?:music\s+)?video|hd\s+rip|hq|hd|remastered|audio)\b/gi, '')
        .trim();
      const tm = isStrictNativeTrackTitleMatch(cleanTitle, strippedTitle || itemTitle, primaryArtist);
      if (!tm.matched) continue;
      if (wantArtistNorm) {
        const hay = normalizeMatchKey(`${itemTitle} ${name.replace(/-/g, ' ')} ${chName}`);
        if (!hay.includes(wantArtistNorm) && !artistNamesMatch(itemTitle, primaryArtist)) continue;
      }
      const durDiff =
        expectedDurationSec && expectedDurationSec > 45
          ? Math.abs(durSec - expectedDurationSec)
          : 0;
      if (expectedDurationSec && expectedDurationSec > 45 && durDiff > 16) continue;
      let score = tm.exact ? 36 : 22;
      const isAudio = mediaType.startsWith('audio/');
      if (isAudio) score += 20;
      if (wantAlbumNorm && normalizeMatchKey(`${itemTitle} ${desc}`).includes(wantAlbumNorm)) {
        score += 24;
      }
      if (expectedDurationSec && expectedDurationSec > 45) {
        if (durDiff <= 4) score += 28;
        else if (durDiff <= 9) score += 16;
        else score += 4;
      }
      scored.push({ name, claimId, durSec, score, isAudio });
    }
    scored.sort((a, b) => b.score - a.score);
    const out: NativeAudioCandidate[] = scored.slice(0, 2).map((pick) => ({
      // ExoPlayer natively follows 302 redirect from $/download to signed HTTP 206 MP4 stream
      url: `https://odysee.com/$/download/${encodeURIComponent(pick.name)}/${pick.claimId}`,
      userAgent: UA_HEADER,
      videoId: `od_${pick.claimId.slice(0, 10)}`,
      source: 'odysee',
      format: pick.isAudio ? 'mp3' : 'mp4',
      bitrateKbps: pick.isAudio ? 192 : 128,
      qualityScore: pick.isAudio ? 16 : 13,
      durationSec: pick.durSec,
      ext: pick.isAudio ? 'mp3' : 'mp4',
      mimeType: pick.isAudio ? 'audio/mpeg' : 'video/mp4',
    }));
    nativeOdyseeCache.set(cacheKey, { ts: Date.now(), candidates: out });
    return out;
  } catch {
    return [];
  }
}

async function resolveDailymotionCandidatesNative(
  title: string,
  artist: string,
  expectedDurationSec?: number,
  forceRefresh = false,
): Promise<NativeAudioCandidate[]> {
  if (!isNative() || !title.trim()) return [];
  const cleanTitle = cleanLyricsTrackTitle(title) || title;
  const primaryArtist = artist.split(/,|\bfeat\.?\b|\bft\.?\b|\s&\s|\sx\s/i)[0].trim() || artist;
  const wantLive = isWantLiveTrack(title);
  const wantArtistNorm = normalizeMatchKey(primaryArtist);
  const cacheKey = `${normalizeMatchKey(cleanTitle)}::${normalizeArtistKey(primaryArtist)}::${wantLive ? 'live' : 'studio'}`;
  if (!forceRefresh) {
    const c = nativeDailymotionCache.get(cacheKey);
    if (c && Date.now() - c.ts < 20 * 60 * 1000) return c.candidates;
  }
  try {
    const q = primaryArtist ? `${primaryArtist} ${cleanTitle}` : cleanTitle;
    const sr = await httpRequestText(
      `https://api.dailymotion.com/videos?search=${encodeURIComponent(q)}&limit=6&fields=id,title,duration,channel,owner.screenname`,
      { headers: { 'User-Agent': UA_HEADER }, timeoutMs: 2400 },
    );
    if (!sr.ok || !sr.text) return [];
    const sj = JSON.parse(sr.text) as {
      list?: Array<{ id?: string; title?: string; duration?: number; channel?: string; 'owner.screenname'?: string }>;
    };
    const hits = (sj.list ?? []).filter((v) => {
      if (!v.id || !v.title) return false;
      const dur = Number(v.duration || 0);
      if (dur < 55 || dur > 600) return false;
      if (v.channel && v.channel !== 'music' && !wantLive) return false;
      if (hasUnwantedNativeFullVariant(title, v.title)) return false;
      if (v['owner.screenname'] && hasUnwantedNativeScVariant(title, v['owner.screenname'])) return false;
      const stripped = v.title
        .replace(/^\s*[^–—-]+?\s*[–—-]\s+/, (m) => {
          const left = normalizeMatchKey(m.replace(/[–—-]+/g, ''));
          return wantArtistNorm && left && (left.includes(wantArtistNorm) || wantArtistNorm.includes(left))
            ? ''
            : m;
        })
        .replace(/\(\s*(?:official\s+)?video\s*\)/gi, '')
        .trim();
      if (!isStrictNativeTrackTitleMatch(cleanTitle, stripped || v.title, primaryArtist).matched) return false;
      if (wantArtistNorm && !normalizeMatchKey(`${v.title} ${v['owner.screenname'] || ''}`).includes(wantArtistNorm)) {
        return false;
      }
      if (expectedDurationSec && expectedDurationSec > 45 && Math.abs(dur - expectedDurationSec) > 15) {
        return false;
      }
      return true;
    });
    const out: NativeAudioCandidate[] = [];
    for (const h of hits.slice(0, 2)) {
      const meta = await httpRequestText(
        `https://www.dailymotion.com/player/metadata/video/${encodeURIComponent(h.id!)}`,
        { headers: { 'User-Agent': UA_HEADER, Accept: 'application/json' }, timeoutMs: 3800 },
      );
      if (!meta.ok || !meta.text) continue;
      const mj = JSON.parse(meta.text) as {
        qualities?: Record<string, Array<{ type?: string; url?: string }>>;
      };
      const qualities = mj.qualities ?? {};
      // 1) Prefer progressive MP4 if Dailymotion exposes one
      const mp4Keys = ['480', '380', '720', '240'];
      let mp4Url = '';
      for (const qKey of mp4Keys) {
        const match = (qualities[qKey] ?? []).find(
          (q) => q?.url?.startsWith('https://') && /mp4/i.test(q.type || ''),
        );
        if (match?.url) {
          mp4Url = match.url;
          break;
        }
      }
      if (mp4Url) {
        out.push({
          url: mp4Url,
          userAgent: UA_HEADER,
          videoId: `dm_mp4_${h.id}`,
          source: 'dailymotion',
          format: 'mp4',
          bitrateKbps: 128,
          qualityScore: 14,
          durationSec: Math.round(Number(h.duration || 0)),
          ext: 'mp4',
          mimeType: 'video/mp4',
        });
        break;
      }

      // 2) Otherwise fetch master .m3u8 and extract the clean variant URL (strip #cell=... fragment)
      const masterUrl = qualities.auto?.[0]?.url;
      if (masterUrl && masterUrl.startsWith('https://')) {
        let resolvedUrl = masterUrl;
        try {
          const mRes = await httpRequestText(masterUrl, {
            headers: {
              'User-Agent': UA_HEADER,
              Referer: 'https://www.dailymotion.com/',
              Accept: '*/*',
            },
            timeoutMs: 3000,
          });
          if (mRes.ok && mRes.text && mRes.text.includes('#EXTM3U')) {
            const lines = mRes.text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
            let bestBw = -1;
            let bestVar = '';
            for (let i = 0; i < lines.length; i += 1) {
              const line = lines[i];
              if (line.startsWith('#EXT-X-STREAM-INF:')) {
                const bwMatch = line.match(/BANDWIDTH=(\d+)/i);
                const bw = bwMatch ? Number(bwMatch[1]) : 0;
                const nextLine = lines[i + 1];
                if (nextLine && !nextLine.startsWith('#')) {
                  const abs = new URL(nextLine, mRes.url || masterUrl).toString().split('#')[0];
                  if (abs.startsWith('https://') && bw >= bestBw) {
                    bestBw = bw;
                    bestVar = abs;
                  }
                }
              }
            }
            if (!bestVar) {
              const firstUrl = lines.find((l) => !l.startsWith('#'));
              if (firstUrl) {
                const abs = new URL(firstUrl, mRes.url || masterUrl).toString().split('#')[0];
                if (abs.startsWith('https://')) bestVar = abs;
              }
            }
            if (bestVar) resolvedUrl = bestVar;
          }
        } catch {
          // Keep masterUrl as fallback
        }
        out.push({
          url: resolvedUrl,
          userAgent: UA_HEADER,
          videoId: `pt_hls_dm_${h.id}`, // ExoPlayer handles HLS natively
          source: 'dailymotion',
          format: 'aac-hls',
          bitrateKbps: 128,
          qualityScore: 10,
          durationSec: Math.round(Number(h.duration || 0)),
          ext: 'm3u8',
          mimeType: 'application/x-mpegURL',
        });
        break;
      }
    }
    nativeDailymotionCache.set(cacheKey, { ts: Date.now(), candidates: out });
    return out;
  } catch {
    return [];
  }
}

async function resolveDeepOpenArchivesNative(
  title: string,
  artist: string,
  durationSec?: number,
  forceRefresh = false,
  album?: string,
): Promise<NativeAudioCandidate[]> {
  const [od, ia, pt, bc, fw, wm, dm] = await Promise.all([
    resolveOdyseeCandidatesNative(title, artist, durationSec, forceRefresh, album),
    resolveInternetArchiveCandidatesNative(title, artist, durationSec, forceRefresh),
    resolvePeerTubeCandidatesNative(title, artist, durationSec, forceRefresh),
    resolveBandcampCandidatesNative(title, artist, durationSec, forceRefresh),
    resolveFunkwhaleCandidatesNative(title, artist, durationSec, forceRefresh),
    resolveWikimediaCandidatesNative(title, artist, durationSec, forceRefresh),
    resolveDailymotionCandidatesNative(title, artist, durationSec, forceRefresh),
  ]);
  return sortCandidatesByQuality([...ia, ...fw, ...wm, ...bc, ...pt, ...od, ...dm]);
}

export async function resolveBestDownloadableAudioNative(
  title: string,
  artist: string,
  durationSec?: number,
  album?: string,
): Promise<NativeAudioCandidate | null> {
  if (!title.trim()) return null;
  const [ia, aud, sc, od, pt, bc, fw, wm] = await Promise.all([
    resolveInternetArchiveCandidatesNative(title, artist || '', durationSec, false),
    resolveAudiusCandidatesNative(title, artist || '', durationSec, false),
    resolveSoundCloudCandidatesNative(title, artist || '', durationSec, false, album),
    resolveOdyseeCandidatesNative(title, artist || '', durationSec, false, album),
    resolvePeerTubeCandidatesNative(title, artist || '', durationSec, false),
    resolveBandcampCandidatesNative(title, artist || '', durationSec, false),
    resolveFunkwhaleCandidatesNative(title, artist || '', durationSec, false),
    resolveWikimediaCandidatesNative(title, artist || '', durationSec, false),
  ]);
  const downloadable = sortCandidatesByQuality([
    ...ia,
    ...fw,
    ...wm,
    ...aud,
    ...bc,
    ...pt.filter((c) => !c.videoId.startsWith('pt_hls_')),
    ...od,
    ...sc.filter((c) => !c.videoId.startsWith('sc_hls_')),
  ]);
  if (downloadable.length > 0) return downloadable[0];
  return null;
}

export async function resolveAllOpenArchiveCandidatesNative(
  title: string,
  artist: string,
  durationSec?: number,
  forceRefresh = false,
  album?: string,
): Promise<NativeAudioCandidate[]> {
  if (!isNative() || !title.trim()) return [];
  const [sc, aud, od, dm, ia, pt, bc, fw, wm] = await Promise.all([
    resolveSoundCloudCandidatesNative(title, artist || '', durationSec, forceRefresh, album).catch(() => []),
    resolveAudiusCandidatesNative(title, artist || '', durationSec, forceRefresh).catch(() => []),
    resolveOdyseeCandidatesNative(title, artist || '', durationSec, forceRefresh, album).catch(() => []),
    resolveDailymotionCandidatesNative(title, artist || '', durationSec, forceRefresh).catch(() => []),
    resolveInternetArchiveCandidatesNative(title, artist || '', durationSec, forceRefresh).catch(() => []),
    resolvePeerTubeCandidatesNative(title, artist || '', durationSec, forceRefresh).catch(() => []),
    resolveBandcampCandidatesNative(title, artist || '', durationSec, forceRefresh).catch(() => []),
    resolveFunkwhaleCandidatesNative(title, artist || '', durationSec, forceRefresh).catch(() => []),
    resolveWikimediaCandidatesNative(title, artist || '', durationSec, forceRefresh).catch(() => []),
  ]);
  const seen = new Set<string>();
  const combined: NativeAudioCandidate[] = [];
  for (const c of sortCandidatesByQuality([...aud, ...ia, ...fw, ...wm, ...bc, ...sc, ...od, ...pt, ...dm])) {
    if (c?.url && !seen.has(c.url)) {
      seen.add(c.url);
      combined.push(c);
    }
  }
  return combined;
}

export async function resolveAltDirectAudioCandidatesNative(
  title: string,
  artist: string,
  durationSec?: number,
  forceRefresh = false,
  album?: string,
): Promise<NativeAudioCandidate[]> {
  if (!isNative() || !title.trim()) return [];
  const scPromise = resolveSoundCloudCandidatesNative(title, artist || '', durationSec, forceRefresh, album).catch(() => [] as NativeAudioCandidate[]);
  const audPromise = resolveAudiusCandidatesNative(title, artist || '', durationSec, forceRefresh).catch(() => [] as NativeAudioCandidate[]);

  // Overlapping fast race: start Tier 1 immediately; if neither yields a studio match within 650ms,
  // launch ALL Tier 2 open sources (Odysee, IA, Bandcamp, PeerTube, Funkwhale, Wikimedia, Dailymotion) in parallel!
  return new Promise<NativeAudioCandidate[]>((resolve) => {
    let settled = false;
    let pending = 2;
    let tier2Started = false;
    const finish = (list: NativeAudioCandidate[]) => {
      if (settled) return;
      settled = true;
      if (tier2Timer !== null) window.clearTimeout(tier2Timer);
      window.clearTimeout(maxWaitTimer);
      resolve(list);
    };
    const track = (p: Promise<NativeAudioCandidate[]>) => {
      void p.then((res) => {
        if (settled) return;
        const sorted = sortCandidatesByQuality([...res]);
        if (sorted.length > 0) {
          finish(sorted);
          return;
        }
        pending -= 1;
        if (pending === 0) {
          if (!tier2Started) startTier2();
          else finish([]);
        }
      });
    };
    const startTier2 = () => {
      if (tier2Started || settled) return;
      tier2Started = true;
      if (tier2Timer !== null) {
        window.clearTimeout(tier2Timer);
        tier2Timer = null;
      }
      const deepProbs = [
        resolveOdyseeCandidatesNative(title, artist || '', durationSec, forceRefresh, album).catch(() => []),
        resolveInternetArchiveCandidatesNative(title, artist || '', durationSec, forceRefresh).catch(() => []),
        resolveBandcampCandidatesNative(title, artist || '', durationSec, forceRefresh).catch(() => []),
        resolvePeerTubeCandidatesNative(title, artist || '', durationSec, forceRefresh).catch(() => []),
        resolveFunkwhaleCandidatesNative(title, artist || '', durationSec, forceRefresh).catch(() => []),
        resolveWikimediaCandidatesNative(title, artist || '', durationSec, forceRefresh).catch(() => []),
        resolveDailymotionCandidatesNative(title, artist || '', durationSec, forceRefresh).catch(() => []),
      ];
      pending += deepProbs.length;
      for (const dp of deepProbs) track(dp);
    };
    let tier2Timer: number | null = window.setTimeout(startTier2, 650);
    const maxWaitTimer = window.setTimeout(() => finish([]), 10000);
    track(scPromise);
    track(audPromise);
  });
}

export async function resolveNativeDirectAudioCandidates(
  videoIds: string[],
  title?: string,
  artist?: string,
  durationSec?: number,
  forceRefresh = false,
  album?: string,
): Promise<NativeAudioCandidate[]> {
  if (!isNative() || (videoIds.length === 0 && !title)) return [];
  const allValidIds = videoIds.filter((id) => /^[a-zA-Z0-9_-]{11}$/.test(id)).slice(0, 5);
  const validIds = allValidIds.slice(0, 2);
  const extraValidIds = allValidIds.slice(2);
  if (forceRefresh) {
    for (const vid of validIds) directAudioCandidatesCache.delete(vid);
  }

  const cleanPlayerUrl = 'https://www.youtube.com/youtubei/v1/player?prettyPrint=false';

  interface MobileClientConfig {
    ua: string;
    headers?: Record<string, string>;
    client: Record<string, unknown>;
    thirdParty?: Record<string, unknown>;
    useWebContext?: boolean;
  }

  const isIosNative = (() => {
    try {
      return Capacitor.getPlatform() === 'ios';
    } catch {
      return false;
    }
  })();

  const visionosClient: MobileClientConfig = {
    ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 15_7_3) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15',
    headers: {
      'X-YouTube-Client-Name': '101',
      'X-YouTube-Client-Version': '1.02',
    },
    client: {
      clientName: 'VISIONOS',
      clientVersion: '1.02',
      deviceMake: 'Apple',
      deviceModel: 'RealityDevice17,1',
      osName: 'visionOS',
      osVersion: '26.5',
      hl: 'es',
      gl: 'ES',
    },
  };

  const vrClient: MobileClientConfig = {
    ua: 'com.google.android.apps.youtube.vr.oculus/1.65.10 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip',
    headers: {
      'X-YouTube-Client-Name': '28',
      'X-YouTube-Client-Version': '1.65.10',
    },
    client: {
      clientName: 'ANDROID_VR',
      clientVersion: '1.65.10',
      deviceMake: 'Oculus',
      deviceModel: 'Quest 3',
      osName: 'Android',
      osVersion: '12L',
      androidSdkVersion: 32,
      hl: 'es',
      gl: 'ES',
    },
  };

  const iosClient: MobileClientConfig = {
    ua: NATIVE_IOS_USER_AGENT,
    headers: {
      'X-YouTube-Client-Name': '5',
      'X-YouTube-Client-Version': '20.10.4',
    },
    client: {
      clientName: 'IOS',
      clientVersion: '20.10.4',
      deviceMake: 'Apple',
      deviceModel: 'iPhone16,2',
      osName: 'iPhone',
      osVersion: '18.3.2.22D82',
      hl: 'es',
      gl: 'ES',
    },
  };

  const primaryClients: MobileClientConfig[] = isIosNative
    ? [iosClient, vrClient, visionosClient]
    : [vrClient, visionosClient];

  const fallbackClient: MobileClientConfig = {
    ua: NATIVE_ANDROID_USER_AGENT,
    headers: {
      'X-YouTube-Client-Name': '3',
      'X-YouTube-Client-Version': '20.10.38',
    },
    client: {
      clientName: 'ANDROID',
      clientVersion: '20.10.38',
      androidSdkVersion: 34,
      hl: 'es',
      gl: 'ES',
    },
  };

  const visitorCtxPromise =
    validIds.length > 0 ? getYouTubeVisitorContext(validIds[0]) : Promise.resolve({ visitorData: '', apiKey: '' });

  const queryClient = async (
    videoId: string,
    cfg: MobileClientConfig,
    visitorData: string,
    apiKey?: string,
  ): Promise<NativeAudioCandidate[]> => {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'User-Agent': cfg.ua,
      ...(visitorData ? { 'X-Goog-Visitor-Id': visitorData } : {}),
      ...(cfg.headers || {}),
    };
    const clientPayload = visitorData
      ? { ...cfg.client, visitorData }
      : cfg.client;
    const reqUrl = apiKey
      ? `${cleanPlayerUrl}&key=${encodeURIComponent(apiKey)}`
      : cleanPlayerUrl;
    const res = await fetchJsonSafe<InnertubePlayerResponse>(reqUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        context: { client: clientPayload },
        videoId,
        contentCheckOk: true,
        racyCheckOk: true,
      }),
      timeoutMs: 1800,
    });
    return extractCandidatesFromPlayerResponse(res, videoId, cfg.ua);
  };

  const collected: NativeAudioCandidate[] = [];
  const seenUrls = new Set<string>();
  const pushUnique = (list: NativeAudioCandidate[]) => {
    for (const c of list) {
      if (!seenUrls.has(c.url)) {
        seenUrls.add(c.url);
        collected.push(c);
      }
    }
  };

  // Only start fast SoundCloud & Audius lookups in parallel; Internet Archive runs strictly as fallback (or for downloads)
  const scPromise = title
    ? resolveSoundCloudCandidatesNative(title, artist || '', durationSec, forceRefresh, album)
    : Promise.resolve<NativeAudioCandidate[]>([]);
  const audPromise = title
    ? resolveAudiusCandidatesNative(title, artist || '', durationSec, forceRefresh)
    : Promise.resolve<NativeAudioCandidate[]>([]);

  let ytCollected: NativeAudioCandidate[] = [];
  if (validIds.length > 0) {
    const cachedHit = forceRefresh
      ? undefined
      : validIds
          .map((vid) => directAudioCandidatesCache.get(vid))
          .find((c) => c && Date.now() - c.ts < 90 * 60 * 1000 && c.candidates.length > 0);
    if (cachedHit) {
      ytCollected = cachedHit.candidates;
    } else {
      const { visitorData, apiKey } = await Promise.race([
        visitorCtxPromise,
        new Promise<{ visitorData: string; apiKey: string }>((resolve) =>
          setTimeout(() => resolve({ visitorData: '', apiKey: '' }), 350),
        ),
      ]);
      const primaryResults = await Promise.all(
        validIds.flatMap((vid) => primaryClients.map((cfg) => queryClient(vid, cfg, visitorData, apiKey))),
      );
      const perBatch: NativeAudioCandidate[] = [];
      const seenBatchUrls = new Set<string>();
      for (const list of primaryResults) {
        for (const cand of list) {
          if (cand.url && !seenBatchUrls.has(cand.url)) {
            seenBatchUrls.add(cand.url);
            perBatch.push(cand);
          }
        }
      }
      if (perBatch.length === 0) {
        const fbResults = await Promise.all(
          validIds.map((vid) => queryClient(vid, fallbackClient, visitorData, apiKey)),
        );
        for (const list of fbResults) {
          for (const cand of list) {
            if (cand.url && !seenBatchUrls.has(cand.url)) {
              seenBatchUrls.add(cand.url);
              perBatch.push(cand);
            }
          }
        }
      }
      // If the top 2 videoIds returned 0 streams (e.g. age-gated LOGIN_REQUIRED), retry backup videoIds!
      if (perBatch.length === 0 && extraValidIds.length > 0) {
        const extraPrimary = await Promise.all(
          extraValidIds.flatMap((vid) => primaryClients.map((cfg) => queryClient(vid, cfg, visitorData, apiKey))),
        );
        for (const list of extraPrimary) {
          for (const cand of list) {
            if (cand.url && !seenBatchUrls.has(cand.url)) {
              seenBatchUrls.add(cand.url);
              perBatch.push(cand);
            }
          }
        }
        if (perBatch.length === 0) {
          const extraFb = await Promise.all(
            extraValidIds.map((vid) => queryClient(vid, fallbackClient, visitorData, apiKey)),
          );
          for (const list of extraFb) {
            for (const cand of list) {
              if (cand.url && !seenBatchUrls.has(cand.url)) {
                seenBatchUrls.add(cand.url);
                perBatch.push(cand);
              }
            }
          }
        }
      }
      if (perBatch.length > 0) {
        const firstVid = perBatch[0].videoId;
        directAudioCandidatesCache.set(firstVid, { ts: Date.now(), candidates: perBatch });
        ytCollected = perBatch;
      }
    }
  }

  if (ytCollected.length > 0) {
    // Return official studio YouTube audio IMMEDIATELY (0ms wait on IA/SC/Audius)
    pushUnique(ytCollected);
    return collected;
  }

  let scFast: NativeAudioCandidate[] = [];
  let audFast: NativeAudioCandidate[] = [];
  const fastAlt = await new Promise<'sc' | 'aud' | 'done'>((resolve) => {
    let scDone = false;
    let audDone = false;
    let settled = false;
    const finish = (kind: 'sc' | 'aud' | 'done') => {
      if (settled) return;
      settled = true;
      resolve(kind);
    };
    const checkDone = () => {
      if (scDone && audDone) finish('done');
    };
    void scPromise
      .then((res) => {
        scDone = true;
        scFast = res;
        if (res.length > 0) finish('sc');
        else checkDone();
      })
      .catch(() => {
        scDone = true;
        checkDone();
      });
    void audPromise
      .then((res) => {
        audDone = true;
        audFast = res;
        if (res.length > 0) finish('aud');
        else checkDone();
      })
      .catch(() => {
        audDone = true;
        checkDone();
      });
  });

  if (fastAlt !== 'done') {
    pushUnique(sortCandidatesByQuality([...audFast, ...scFast]));
    return collected;
  }

  if (title) {
    const deep = await resolveDeepOpenArchivesNative(
      title,
      artist || '',
      durationSec,
      forceRefresh,
      album,
    );
    pushUnique(deep);
  }

  return collected;
}

export async function resolveNativeDirectAudioUrl(
  videoIds: string[],
  title?: string,
  artist?: string,
  durationSec?: number,
): Promise<string | null> {
  const candidates = await resolveNativeDirectAudioCandidates(videoIds, title, artist, durationSec);
  return candidates[0]?.url ?? null;
}

const nativeFallbackAudioCache = new Map<string, { ts: number; url: string | null }>();

export async function resolveFallbackAudioUrlNative(
  rawTitle: string,
  rawArtist: string,
): Promise<string | null> {
  const cleanTitle = cleanLyricsTrackTitle(rawTitle) || rawTitle.trim();
  const primaryArtist =
    rawArtist.split(/,|\bfeat\.?\b|\bft\.?\b|\s&\s|\sx\s/i)[0].trim() || rawArtist.trim();
  if (!cleanTitle) return null;

  const cacheKey = `${normalizeMatchKey(cleanTitle)}::${normalizeArtistKey(primaryArtist)}`;
  const cached = nativeFallbackAudioCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < 15 * 60 * 1000) return cached.url;

  try {
    const term = primaryArtist ? `${primaryArtist} ${cleanTitle}` : cleanTitle;
    const itJson = await fetchItunesJson<{
      results?: Array<{ trackName?: string; artistName?: string; previewUrl?: string }>;
    }>(
      `https://itunes.apple.com/search?term=${encodeURIComponent(term)}&media=music&entity=song&country=ES&limit=6`,
      2800,
    );
    const itRows = (itJson?.results ?? []).filter((r) => Boolean(r.previewUrl));
    const wantNorm = normalizeMatchKey(cleanTitle);
    const picked =
      itRows.find(
        (r) =>
          (!primaryArtist || (r.artistName && artistNamesMatch(r.artistName, primaryArtist))) &&
          r.trackName &&
          normalizeMatchKey(cleanLyricsTrackTitle(r.trackName) || r.trackName) === wantNorm,
      ) ??
      itRows.find(
        (r) => !primaryArtist || (r.artistName && artistNamesMatch(r.artistName, primaryArtist)),
      ) ??
      itRows[0];

    if (picked?.previewUrl) {
      nativeFallbackAudioCache.set(cacheKey, { ts: Date.now(), url: picked.previewUrl });
      return picked.previewUrl;
    }

    const dzJson = await fetchJsonSafe<{
      data?: Array<{ title?: string; preview?: string; artist?: { name?: string } }>;
    }>(`https://api.deezer.com/search/track?q=${encodeURIComponent(term)}&limit=5`, {
      timeoutMs: 2800,
    });
    const dzRows = (dzJson?.data ?? []).filter((r) => Boolean(r.preview));
    const dzPicked =
      dzRows.find(
        (r) => !primaryArtist || (r.artist?.name && artistNamesMatch(r.artist.name, primaryArtist)),
      ) ?? dzRows[0];

    const url = dzPicked?.preview ?? null;
    nativeFallbackAudioCache.set(cacheKey, { ts: Date.now(), url });
    return url;
  } catch {
    return null;
  }
}

export async function resolvePlayableRadioStreamNative(rawUrl: string): Promise<string> {
  const url = (rawUrl || '').trim();
  if (!isNative() || !url) return url;
  const lower = url.split('?')[0].toLowerCase();
  if (!lower.endsWith('.pls') && !lower.endsWith('.m3u')) {
    return url;
  }
  try {
    const res = await httpRequestText(url, { timeoutMs: 3500 });
    if (!res.ok || !res.text) return url;
    const lines = res.text.split(/\r?\n/).map((l) => l.trim());
    for (const line of lines) {
      if (!line || line.startsWith('#')) continue;
      if (lower.endsWith('.pls')) {
        const m = line.match(/^File\d+=(https?:\/\/.+)$/i);
        if (m?.[1]) return m[1].trim();
      } else if (/^https?:\/\//i.test(line)) {
        return line;
      }
    }
  } catch {
    // Keep original URL on failure
  }
  return url;
}

const NON_MUSIC_CHANNEL_RE =
  /\b(national park|wildlife|alligator|airboat|swamp|tour guide|tours and rides|fishing|entropia|mmo|high school|marching band|drumline|gator band|real estate|weather forecast|news channel|football club|soccer)\b/i;

const MUSIC_CHANNEL_CUE_RE =
  /\b(m[uú]sica|music|banda|grupo|rock|pop|indie|punk|metal|hip\s?hop|rap|jazz|folk|electronic|dj|cantante|singer|song|canci[oó]n|canciones|disco|discograf[ií]a|[aá]lbum|album|single|spotify|bandcamp|sello|records|tema|topic|guitar|acoustic|directo)\b/i;

async function fetchYouTubeChannelRssCatalog(browseId: string) {
  if (!/^UC[A-Za-z0-9_-]{10,40}$/.test(browseId)) return null;
  try {
    const [rssRes, htmlRes] = await Promise.all([
      httpRequestText(
        `https://www.youtube.com/feeds/videos.xml?channel_id=${encodeURIComponent(browseId)}`,
        { headers: { 'User-Agent': UA_HEADER }, timeoutMs: 3500 },
      ),
      httpRequestText(`https://www.youtube.com/channel/${encodeURIComponent(browseId)}`, {
        headers: { 'User-Agent': UA_HEADER, 'Accept-Language': 'es-ES,es;q=0.9' },
        timeoutMs: 3500,
      }),
    ]);

    const xml = rssRes.ok ? rssRes.text : '';
    const html = htmlRes.ok ? htmlRes.text : '';
    if (!xml && !html) return null;

    const ogTitle = html.match(/<meta property="og:title" content="([^"]+)"/)?.[1];
    const ogImage = html.match(/<meta property="og:image" content="([^"]+)"/)?.[1];
    const ogDesc = html.match(/<meta property="og:description" content="([^"]+)"/)?.[1];
    const rssAuthor = xml.match(/<author>\s*<name>([\s\S]*?)<\/name>/)?.[1];

    const artistName = decodeXmlEntities(ogTitle || rssAuthor || '')
      .replace(/\s*-\s*(?:Topic|Tema)$/i, '')
      .trim();
    if (!artistName) return null;

    const coverUrl = ogImage
      ? decodeXmlEntities(ogImage)
      : '/src/assets/images/cover_midnight_synth_1797270672135.jpg';
    const channelDesc = ogDesc ? decodeXmlEntities(ogDesc).replace(/\s+/g, ' ').trim() : '';

    const tracks: Track[] = [];
    const seenVids = new Set<string>();
    const artistTokens = normalizeMatchKey(artistName)
      .replace(/^(el|la|los|las|the)\s+/i, '')
      .trim();

    for (const m of xml.matchAll(/<entry>([\s\S]*?)<\/entry>/g)) {
      const block = m[1];
      const vid = block.match(/<yt:videoId>([^<]+)<\/yt:videoId>/)?.[1]?.trim();
      const rawTitle = block.match(/<title>([\s\S]*?)<\/title>/)?.[1];
      if (!vid || !rawTitle || seenVids.has(vid)) continue;
      seenVids.add(vid);

      let cleanTitle = decodeXmlEntities(rawTitle).replace(/\s+/g, ' ').trim();
      const dashParts = cleanTitle.split(/\s+[-–—]\s+/);
      if (dashParts.length >= 2) {
        const lastNorm = normalizeMatchKey(dashParts[dashParts.length - 1]);
        const firstNorm = normalizeMatchKey(dashParts[0]);
        if (
          lastNorm &&
          (lastNorm === normalizeMatchKey(artistName) || (artistTokens && lastNorm === artistTokens))
        ) {
          cleanTitle = dashParts.slice(0, -1).join(' - ').trim() || cleanTitle;
        } else if (
          firstNorm &&
          (firstNorm === normalizeMatchKey(artistName) || (artistTokens && firstNorm === artistTokens))
        ) {
          cleanTitle = dashParts.slice(1).join(' - ').trim() || cleanTitle;
        }
      }

      const pubStr = block.match(/<published>([^<]+)<\/published>/)?.[1];
      const pubYear = pubStr ? parseValidYear(pubStr) : undefined;
      const thumbRaw = block.match(/<media:thumbnail[^>]*url="([^"]+)"/)?.[1];
      const thumb = thumbRaw || `https://i.ytimg.com/vi/${vid}/hqdefault.jpg`;
      const { bpm, keyIndex } = deterministicAudioSeed(`${cleanTitle}:${artistName}`);
      tracks.push({
        id: `yt_${vid}`,
        title: cleanTitle.slice(0, 200),
        artist: artistName.slice(0, 200),
        album: 'Catálogo',
        durationMs: 205000,
        coverUrl: thumb,
        genre: 'Catálogo',
        year: pubYear,
        source: 'spotify',
        bpm,
        keyIndex,
      });
    }

    if (tracks.length === 0) return null;
    const bioInfo = await getArtistBioInfoNative(artistName, []);
    return {
      artist: {
        id: `yt_ar_${browseId}`,
        name: artistName,
        coverUrl,
        monthlyListeners: 18500,
        bio: bioInfo.bio || channelDesc || bioInfo.description,
        description: channelDesc || bioInfo.description,
        genres: bioInfo.genres,
        wikiUrl: bioInfo.wikiUrl,
      },
      tracks,
      albums: [] as SearchAlbumResult[],
    };
  } catch {
    return null;
  }
}

async function buildYouTubeMusicAlbum(rawBrowseId: string) {
  const browseId = rawBrowseId.replace(/^yt_al_/, '');
  if (!/^MPREb_[A-Za-z0-9_-]+$/.test(browseId)) return null;
  const d = await postYtmJson('browse', { browseId }, 4000);
  if (!d) return null;

  type YtmRun = { text?: string; navigationEndpoint?: { browseEndpoint?: { browseId?: string } } };
  const tabs = (d as {
    contents?: {
      twoColumnBrowseResultsRenderer?: {
        tabs?: Array<{
          tabRenderer?: {
            content?: {
              sectionListRenderer?: {
                contents?: Array<{
                  musicResponsiveHeaderRenderer?: {
                    title?: { runs?: YtmRun[] };
                    subtitle?: { runs?: YtmRun[] };
                    straplineTextOne?: { runs?: YtmRun[] };
                    thumbnail?: {
                      musicThumbnailRenderer?: { thumbnail?: { thumbnails?: Array<{ url?: string }> } };
                    };
                  };
                }>;
              };
            };
          };
        }>;
        secondaryContents?: {
          sectionListRenderer?: {
            contents?: Array<{
              musicShelfRenderer?: {
                contents?: Array<{
                  musicResponsiveListItemRenderer?: {
                    playlistItemData?: { videoId?: string };
                    flexColumns?: Array<{
                      musicResponsiveListItemFlexColumnRenderer?: { text?: { runs?: YtmRun[] } };
                    }>;
                    fixedColumns?: Array<{
                      musicResponsiveListItemFixedColumnRenderer?: { text?: { runs?: YtmRun[] } };
                    }>;
                  };
                }>;
              };
            }>;
          };
        };
      };
    };
  })?.contents?.twoColumnBrowseResultsRenderer;

  const header =
    tabs?.tabs?.[0]?.tabRenderer?.content?.sectionListRenderer?.contents?.[0]
      ?.musicResponsiveHeaderRenderer;
  const albumTitle = header?.title?.runs?.map((r) => r.text || '').join('').trim();
  if (!albumTitle) return null;
  const artistName =
    header?.straplineTextOne?.runs?.map((r) => r.text || '').join('').trim() || 'Artista';
  const artistUcId = header?.straplineTextOne?.runs?.find((r) =>
    r.navigationEndpoint?.browseEndpoint?.browseId?.startsWith('UC'),
  )?.navigationEndpoint?.browseEndpoint?.browseId;
  const subtitle = header?.subtitle?.runs?.map((r) => r.text || '').join('') || '';
  const yearMatch = subtitle.match(/\b(19\d{2}|20\d{2})\b/);
  const year = yearMatch ? Number(yearMatch[1]) : undefined;
  const cover =
    header?.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails?.slice(-1)?.[0]?.url ||
    '/src/assets/images/cover_solar_chill_1797270672355.jpg';

  const shelfContents =
    tabs?.secondaryContents?.sectionListRenderer?.contents?.[0]?.musicShelfRenderer?.contents ?? [];
  const tracks: Track[] = [];
  for (const item of shelfContents) {
    const m = item.musicResponsiveListItemRenderer;
    const vid = m?.playlistItemData?.videoId;
    const title = m?.flexColumns?.[0]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs
      ?.map((r) => r.text || '')
      .join('')
      .trim();
    if (!title) continue;
    const durStr =
      m?.fixedColumns?.[0]?.musicResponsiveListItemFixedColumnRenderer?.text?.runs
        ?.map((r) => r.text || '')
        .join('') || '';
    const { bpm, keyIndex } = deterministicAudioSeed(`${title}:${artistName}`);
    tracks.push({
      id: vid ? `yt_${vid}` : sanitizeSafeId(`${albumTitle}:${title}`, 'yt_tr'),
      title: title.slice(0, 200),
      artist: artistName.slice(0, 200),
      album: albumTitle.slice(0, 200),
      albumId: `yt_al_${browseId}`,
      durationMs: parseYtmDurationMs(durStr),
      coverUrl: cover,
      genre: 'Catálogo',
      year,
      source: 'spotify',
      bpm,
      keyIndex,
    });
  }

  return {
    artistUcId,
    album: {
      id: `yt_al_${browseId}`,
      name: albumTitle,
      artist: artistName,
      coverUrl: cover,
      year,
      recordType: classifyReleaseType({
        title: albumTitle,
        artistName,
        dzRecordType: /ep/i.test(subtitle) ? 'ep' : /single|sencillo/i.test(subtitle) ? 'single' : 'album',
        dzTrackCount: tracks.length,
      }),
    },
    tracks,
  };
}

async function buildYouTubeMusicArtistCatalog(rawUcId: string) {
  const browseId = rawUcId.replace(/^yt_ar_/, '');
  if (!/^UC[A-Za-z0-9_-]{10,40}$/.test(browseId)) return null;
  const d = await postYtmJson('browse', { browseId }, 4000);

  if (d) {
    type YtmRun = { text?: string; navigationEndpoint?: { browseEndpoint?: { browseId?: string } } };
    const root = d as {
      header?: {
        musicImmersiveHeaderRenderer?: {
          title?: { runs?: YtmRun[] };
          thumbnail?: { musicThumbnailRenderer?: { thumbnail?: { thumbnails?: Array<{ url?: string }> } } };
        };
        musicVisualHeaderRenderer?: {
          title?: { runs?: YtmRun[] };
          thumbnail?: { musicThumbnailRenderer?: { thumbnail?: { thumbnails?: Array<{ url?: string }> } } };
        };
      };
      contents?: {
        singleColumnBrowseResultsRenderer?: {
          tabs?: Array<{
            tabRenderer?: {
              content?: {
                sectionListRenderer?: {
                  contents?: Array<{
                    musicShelfRenderer?: {
                      contents?: Array<{
                        musicResponsiveListItemRenderer?: {
                          playlistItemData?: { videoId?: string };
                          overlay?: {
                            musicItemThumbnailOverlayRenderer?: {
                              content?: {
                                musicPlayButtonRenderer?: {
                                  playNavigationEndpoint?: { watchEndpoint?: { videoId?: string } };
                                };
                              };
                            };
                          };
                          thumbnail?: {
                            musicThumbnailRenderer?: { thumbnail?: { thumbnails?: Array<{ url?: string }> } };
                          };
                          flexColumns?: Array<{
                            musicResponsiveListItemFlexColumnRenderer?: { text?: { runs?: YtmRun[] } };
                          }>;
                        };
                      }>;
                    };
                    musicCarouselShelfRenderer?: {
                      header?: {
                        musicCarouselShelfBasicHeaderRenderer?: {
                          title?: { runs?: YtmRun[] };
                        };
                      };
                      contents?: Array<{
                        musicTwoRowItemRenderer?: {
                          title?: { runs?: YtmRun[] };
                          subtitle?: { runs?: YtmRun[] };
                          navigationEndpoint?: { browseEndpoint?: { browseId?: string } };
                          thumbnailRenderer?: {
                            musicThumbnailRenderer?: { thumbnail?: { thumbnails?: Array<{ url?: string }> } };
                          };
                        };
                      }>;
                    };
                  }>;
                };
              };
            };
          }>;
        };
      };
    };

    const header =
      root.header?.musicImmersiveHeaderRenderer || root.header?.musicVisualHeaderRenderer;
    const artistName = header?.title?.runs?.map((r) => r.text || '').join('').trim();
    if (artistName) {
      const coverUrl =
        header?.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails?.slice(-1)?.[0]?.url ||
        '/src/assets/images/cover_midnight_synth_1797270672135.jpg';

      const secs =
        root.contents?.singleColumnBrowseResultsRenderer?.tabs?.[0]?.tabRenderer?.content
          ?.sectionListRenderer?.contents ?? [];

      const tracks: Track[] = [];
      const albums: SearchAlbumResult[] = [];
      const seenAlbumIds = new Set<string>();

      for (const sec of secs) {
        for (const it of sec.musicShelfRenderer?.contents ?? []) {
          const m = it.musicResponsiveListItemRenderer;
          const vid =
            m?.playlistItemData?.videoId ||
            m?.overlay?.musicItemThumbnailOverlayRenderer?.content?.musicPlayButtonRenderer
              ?.playNavigationEndpoint?.watchEndpoint?.videoId;
          const title = m?.flexColumns?.[0]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs
            ?.map((r) => r.text || '')
            .join('')
            .trim();
          if (!title) continue;
          const albumRuns = m?.flexColumns?.[2]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs;
          const albumTitle = albumRuns?.map((r) => r.text || '').join('').trim() || 'Sencillo';
          const albumBrowseId = albumRuns?.find((r) =>
            r.navigationEndpoint?.browseEndpoint?.browseId?.startsWith('MPREb_'),
          )?.navigationEndpoint?.browseEndpoint?.browseId;
          const thumb =
            m?.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails?.slice(-1)?.[0]?.url || coverUrl;
          const { bpm, keyIndex } = deterministicAudioSeed(`${title}:${artistName}`);
          tracks.push({
            id: vid ? `yt_${vid}` : sanitizeSafeId(`${artistName}:${title}`, 'yt_tr'),
            title: title.slice(0, 200),
            artist: artistName.slice(0, 200),
            album: albumTitle.slice(0, 200),
            ...(albumBrowseId ? { albumId: `yt_al_${albumBrowseId}` } : {}),
            durationMs: 205000,
            coverUrl: thumb,
            genre: 'Catálogo',
            source: 'spotify',
            bpm,
            keyIndex,
          });
        }

        const carouselTitle =
          sec.musicCarouselShelfRenderer?.header?.musicCarouselShelfBasicHeaderRenderer?.title?.runs
            ?.map((r) => r.text || '')
            .join('') || '';
        if (/álbum|album|single|sencillo|ep/i.test(carouselTitle)) {
          for (const card of sec.musicCarouselShelfRenderer?.contents ?? []) {
            const tw = card.musicTwoRowItemRenderer;
            const alTitle = tw?.title?.runs?.map((r) => r.text || '').join('').trim();
            const bid = tw?.navigationEndpoint?.browseEndpoint?.browseId;
            if (!alTitle || !bid || !bid.startsWith('MPREb_')) continue;
            const idStr = `yt_al_${bid}`;
            if (seenAlbumIds.has(idStr)) continue;
            seenAlbumIds.add(idStr);
            const sub = tw?.subtitle?.runs?.map((r) => r.text || '').join('') || '';
            const yMatch = sub.match(/\b(19\d{2}|20\d{2})\b/);
            const year = yMatch ? Number(yMatch[1]) : undefined;
            const alCover =
              tw?.thumbnailRenderer?.musicThumbnailRenderer?.thumbnail?.thumbnails?.slice(-1)?.[0]?.url ||
              coverUrl;
            albums.push({
              id: idStr,
              name: alTitle,
              artist: artistName,
              coverUrl: alCover,
              year,
              recordType: classifyReleaseType({
                title: alTitle,
                artistName,
                dzRecordType: /sencillo|single/i.test(carouselTitle) || /sencillo|single/i.test(sub)
                  ? 'single'
                  : /ep/i.test(sub)
                    ? 'ep'
                    : 'album',
              }),
            });
          }
        }
      }

      if (tracks.length > 0 || albums.length > 0) {
        const bioInfo = await getArtistBioInfoNative(artistName, []);
        return {
          artist: {
            id: `yt_ar_${browseId}`,
            name: artistName,
            coverUrl: albums[0]?.coverUrl || coverUrl,
            monthlyListeners: 25000,
            bio: bioInfo.bio,
            description: bioInfo.description,
            genres: bioInfo.genres,
            wikiUrl: bioInfo.wikiUrl,
          },
          tracks,
          albums,
        };
      }
    }
  }

  return fetchYouTubeChannelRssCatalog(browseId);
}

async function searchYouTubeChannelsForMusic(
  query: string,
): Promise<Array<SearchArtistResult & { description?: string; boost?: number }>> {
  const cleanQ = query.trim();
  if (cleanQ.length < 3) return [];

  const qLower = cleanQ.toLowerCase();
  const hasCue = MUSIC_CHANNEL_CUE_RE.test(qLower);
  const terms = hasCue ? [cleanQ] : [cleanQ, `${cleanQ} musica`, `${cleanQ} banda`];

  const fetchChannelsForTerm = async (term: string, isMusicHintTerm: boolean) => {
    const res = await httpRequestText(
      `https://www.youtube.com/results?search_query=${encodeURIComponent(term)}&sp=EgIQAg%253D%253D`,
      { headers: { 'User-Agent': UA_HEADER, 'Accept-Language': 'es-ES,es;q=0.9' }, timeoutMs: 3200 },
    );
    if (!res.ok) return [];
    const m = res.text.match(/var ytInitialData = (\{[\s\S]*?\});<\/script>/);
    if (!m?.[1]) return [];
    try {
      const parsed = JSON.parse(m[1]) as {
        contents?: {
          twoColumnSearchResultsRenderer?: {
            primaryContents?: {
              sectionListRenderer?: {
                contents?: Array<{
                  itemSectionRenderer?: {
                    contents?: Array<{
                      channelRenderer?: {
                        channelId?: string;
                        title?: { simpleText?: string };
                        descriptionSnippet?: { runs?: Array<{ text?: string }> };
                        thumbnail?: { thumbnails?: Array<{ url?: string }> };
                      };
                    }>;
                  };
                }>;
              };
            };
          };
        };
      };

      const secs =
        parsed.contents?.twoColumnSearchResultsRenderer?.primaryContents?.sectionListRenderer
          ?.contents ?? [];
      const list: Array<SearchArtistResult & { description?: string; boost?: number }> = [];
      for (const sec of secs) {
        for (const item of sec.itemSectionRenderer?.contents ?? []) {
          const cr = item.channelRenderer;
          const cid = cr?.channelId;
          const title = cr?.title?.simpleText?.trim();
          if (!cid || !/^UC[A-Za-z0-9_-]{10,40}$/.test(cid) || !title) continue;
          const desc = cr?.descriptionSnippet?.runs?.map((r) => r.text || '').join('').trim() || '';
          const combined = `${title} ${desc}`;
          const isMusicDesc = MUSIC_CHANNEL_CUE_RE.test(combined);
          if (NON_MUSIC_CHANNEL_RE.test(combined) && !isMusicDesc) continue;
          if (!isMusicHintTerm && !isMusicDesc && !/\b(topic|tema)\b/i.test(title)) continue;

          const qWords = normalizeMatchKey(cleanQ.replace(/^(el|la|los|las|the)\s+/i, ''))
            .split(' ')
            .filter((w) => w.length >= 3);
          const titleNorm = normalizeMatchKey(title);
          const descNorm = normalizeMatchKey(desc);
          if (qWords.length > 0 && !titleNorm.includes(qWords[0]) && !descNorm.includes(qWords[0])) {
            continue;
          }
          const descWordHits = qWords.filter((w) => descNorm.includes(w)).length;

          let thumb = cr?.thumbnail?.thumbnails?.slice(-1)?.[0]?.url || '';
          if (thumb.startsWith('//')) thumb = `https:${thumb}`;
          thumb = thumb.replace(/=s\d+-c-k/, '=s500-c-k');

          list.push({
            id: `yt_ar_${cid}`,
            name: title.replace(/\s*-\s*(?:Topic|Tema)$/i, '').trim(),
            coverUrl: thumb,
            monthlyListeners: isMusicDesc ? 22000 : 12000,
            genre: isMusicDesc ? 'Banda / Música' : 'YouTube Music',
            description: desc,
            boost: (isMusicDesc ? 8000 : 0) + descWordHits * 12000,
          });
          if (list.length >= 6) break;
        }
      }
      return list;
    } catch {
      return [];
    }
  };

  const results = await Promise.all(
    terms.map((t, idx) => fetchChannelsForTerm(t, idx > 0 || hasCue)),
  );
  const byId = new Map<string, SearchArtistResult & { description?: string; boost?: number }>();
  for (const group of results) {
    for (const item of group) {
      const prev = byId.get(item.id);
      if (!prev || (item.boost || 0) > (prev.boost || 0)) {
        byId.set(item.id, item);
      }
    }
  }
  return Array.from(byId.values()).slice(0, 8);
}

async function searchYouTubeMusicArtists(query: string): Promise<SearchArtistResult[]> {
  const [artistRes, allRes] = await Promise.all([
    postYtmJson('search', { query, params: 'EgWKAQIgAWoKEAkQChADEAUQBA%3D%3D' }, 3000),
    postYtmJson('search', { query }, 3000),
  ]);

  const found: SearchArtistResult[] = [];
  const seenIds = new Set<string>();
  type YtmRun = { text?: string; navigationEndpoint?: { browseEndpoint?: { browseId?: string } } };
  const extractSecs = (d: Record<string, unknown> | null) =>
    ((d as {
      contents?: {
        tabbedSearchResultsRenderer?: {
          tabs?: Array<{
            tabRenderer?: {
              content?: {
                sectionListRenderer?: {
                  contents?: Array<{
                    musicCardShelfRenderer?: {
                      title?: { runs?: YtmRun[] };
                      thumbnail?: {
                        musicThumbnailRenderer?: { thumbnail?: { thumbnails?: Array<{ url?: string }> } };
                      };
                    };
                    musicShelfRenderer?: {
                      contents?: Array<{
                        musicResponsiveListItemRenderer?: {
                          navigationEndpoint?: { browseEndpoint?: { browseId?: string } };
                          flexColumns?: Array<{
                            musicResponsiveListItemFlexColumnRenderer?: { text?: { runs?: YtmRun[] } };
                          }>;
                          thumbnail?: {
                            musicThumbnailRenderer?: { thumbnail?: { thumbnails?: Array<{ url?: string }> } };
                          };
                        };
                      }>;
                    };
                  }>;
                };
              };
            };
          }>;
        };
      };
    })?.contents?.tabbedSearchResultsRenderer?.tabs?.[0]?.tabRenderer?.content?.sectionListRenderer
      ?.contents) ?? [];

  for (const sec of [...extractSecs(artistRes), ...extractSecs(allRes)]) {
    const card = sec.musicCardShelfRenderer;
    if (card) {
      const bid = card.title?.runs?.[0]?.navigationEndpoint?.browseEndpoint?.browseId;
      const title = card.title?.runs?.map((r) => r.text || '').join('').trim();
      const thumb =
        card.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails?.slice(-1)?.[0]?.url || '';
      if (bid?.startsWith('UC') && title && !seenIds.has(bid)) {
        seenIds.add(bid);
        found.push({ id: `yt_ar_${bid}`, name: title, coverUrl: thumb, monthlyListeners: 25000 });
      } else if (bid?.startsWith('MPREb_') && title) {
        const alData = await buildYouTubeMusicAlbum(bid);
        if (alData?.artistUcId && !seenIds.has(alData.artistUcId)) {
          seenIds.add(alData.artistUcId);
          found.push({
            id: `yt_ar_${alData.artistUcId}`,
            name: alData.album.artist,
            coverUrl: alData.album.coverUrl || thumb,
            monthlyListeners: 25000,
          });
        }
      }
    }

    for (const item of (sec.musicShelfRenderer?.contents ?? []).slice(0, 6)) {
      const m = item.musicResponsiveListItemRenderer;
      const bid = m?.navigationEndpoint?.browseEndpoint?.browseId;
      const name = m?.flexColumns?.[0]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs
        ?.map((r) => r.text || '')
        .join('')
        .trim();
      const sub = m?.flexColumns?.[1]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs
        ?.map((r) => r.text || '')
        .join('')
        .trim();
      const thumb =
        m?.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails?.slice(-1)?.[0]?.url || '';
      if (bid?.startsWith('UC') && name && !seenIds.has(bid) && (!sub || /artista|artist/i.test(sub))) {
        seenIds.add(bid);
        found.push({ id: `yt_ar_${bid}`, name, coverUrl: thumb, monthlyListeners: 15000 });
      }
    }
  }
  return found;
}

// =============================================================================
// Public Native Catalog Methods (Full parity with server.ts)
// =============================================================================

function scoreArtistRelevance(artistName: string, query: string, fans: number): number {
  const na = normalizeMatchKey(artistName);
  const nq = normalizeMatchKey(query);
  if (!na || !nq) return 0;

  let tier = 0;
  if (na === nq) tier = 50000;
  else if (artistNamesMatch(artistName, query)) tier = 40000;
  else if (na.startsWith(`${nq} `) || na.startsWith(nq)) tier = 30000;
  else {
    const words = na.split(' ');
    const qWords = nq.split(' ');
    if (qWords.every((w) => words.includes(w))) tier = 22000;
    else if (na.includes(nq)) tier = 12000;
  }
  return tier + Math.round(Math.log10(Math.max(10, fans)) * 1000);
}

export async function searchCatalogNative(
  rawQuery: string,
  signal?: AbortSignal,
): Promise<{
  tracks: Track[];
  artists: SearchArtistResult[];
  albums: SearchAlbumResult[];
  playlists: SearchPlaylistResult[];
}> {
  const q = rawQuery.trim().slice(0, 180);
  if (!q) return { tracks: [], artists: [], albums: [], playlists: [] };

  const qForLink = /spotify\.link|spoti\.fi|open\.spotify\.com|spotify:/i.test(q)
    ? await resolveShortSpotifyUrl(q)
    : q;

  const spArtistMatch = qForLink.match(
    /open\.spotify\.com\/(?:intl-[a-z]{2}\/)?artist\/([a-zA-Z0-9]{10,40})|spotify:artist:([a-zA-Z0-9]{10,40})/,
  );
  const explicitSpArtistId = spArtistMatch?.[1] || spArtistMatch?.[2];
  if (explicitSpArtistId) {
    const spData = await fetchSpotifyEmbedArtist(explicitSpArtistId);
    if (spData) {
      return { tracks: spData.tracks, artists: [spData.artist], albums: [], playlists: [] };
    }
  }

  const spAlbumMatch = qForLink.match(
    /open\.spotify\.com\/(?:intl-[a-z]{2}\/)?album\/([a-zA-Z0-9]{10,40})|spotify:album:([a-zA-Z0-9]{10,40})/,
  );
  const explicitSpAlbumId = spAlbumMatch?.[1] || spAlbumMatch?.[2];
  if (explicitSpAlbumId) {
    const spAl = await fetchSpotifyEmbedAlbum(explicitSpAlbumId);
    if (spAl) {
      return { tracks: spAl.tracks, artists: [], albums: [spAl.album], playlists: [] };
    }
  }

  const spTrackMatch = qForLink.match(
    /open\.spotify\.com\/(?:intl-[a-z]{2}\/)?track\/([a-zA-Z0-9]{10,40})|spotify:track:([a-zA-Z0-9]{10,40})/,
  );
  const explicitSpTrackId = spTrackMatch?.[1] || spTrackMatch?.[2];
  if (explicitSpTrackId) {
    const spTr = await fetchSpotifyEmbedTrack(explicitSpTrackId);
    if (spTr) {
      return { tracks: [spTr], artists: [], albums: [], playlists: [] };
    }
  }

  const cacheKey = normalizeMatchKey(q) || q.toLowerCase();
  const cached = searchCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < 15 * 60 * 1000) return cached.data;

  const encoded = encodeURIComponent(q);
  const qNoArticle = q.replace(/^(el|la|los|las|the)\s+/i, '').trim();
  const hasLeadingArticle = Boolean(qNoArticle && qNoArticle.toLowerCase() !== q.toLowerCase());

  const [trackJson, artistJson, albumJson, playlistJson, itArtistJson] = await Promise.all([
    fetchDeezerJson<{ data?: DeezerTrackPayload[] }>(
      `https://api.deezer.com/search/track?q=${encoded}&limit=20`,
      4000,
      signal,
    ),
    fetchDeezerJson<{
      data?: Array<{
        id?: number;
        name?: string;
        picture_big?: string;
        picture_medium?: string;
        nb_fan?: number;
      }>;
    }>(`https://api.deezer.com/search/artist?q=${encoded}&limit=25`, 4000, signal),
    fetchDeezerJson<{
      data?: Array<{
        id?: number;
        title?: string;
        cover_big?: string;
        cover_medium?: string;
        record_type?: string;
        nb_tracks?: number;
        artist?: { name?: string };
      }>;
    }>(`https://api.deezer.com/search/album?q=${encoded}&limit=10`, 4000, signal),
    fetchDeezerJson<{
      data?: Array<{
        id?: number;
        title?: string;
        nb_tracks?: number;
        picture_big?: string;
        picture_medium?: string;
        user?: { name?: string };
      }>;
    }>(`https://api.deezer.com/search/playlist?q=${encoded}&limit=8`, 4000, signal),
    fetchItunesJson<{
      results?: Array<{ artistId?: number; artistName?: string; primaryGenreName?: string }>;
    }>(
      `https://itunes.apple.com/search?term=${encoded}&media=music&entity=musicArtist&country=ES&limit=12`,
      3500,
      signal,
    ),
  ]);

  const tracks: Track[] = [];
  const albums: SearchAlbumResult[] = [];
  const playlists: SearchPlaylistResult[] = [];
  const rawArtistsById = new Map<
    string,
    SearchArtistResult & { score: number; source: 'dz' | 'it' | 'sp' | 'yt'; exactFans?: boolean }
  >();
  const effectiveMatchQuery = hasLeadingArticle ? qNoArticle : q;

  const upsertArtistCandidate = (
    id: string,
    name: string,
    coverUrl: string,
    fans: number,
    source: 'dz' | 'it' | 'sp' | 'yt',
    exactFans = false,
    genre?: string,
  ) => {
    if (!id || !name) return;
    const prev = rawArtistsById.get(id);
    const resolvedFans =
      exactFans || !prev?.exactFans
        ? exactFans
          ? fans
          : Math.max(fans, prev?.monthlyListeners || 0)
        : prev.monthlyListeners;
    const score = Math.max(
      scoreArtistRelevance(name, q, resolvedFans),
      hasLeadingArticle ? scoreArtistRelevance(name, qNoArticle, resolvedFans) : 0,
    );
    rawArtistsById.set(id, {
      id,
      name,
      coverUrl: coverUrl || prev?.coverUrl || '',
      monthlyListeners: resolvedFans,
      score,
      source,
      exactFans: Boolean(exactFans || prev?.exactFans),
      genre: genre || prev?.genre,
    });
  };

  for (const item of trackJson?.data ?? []) {
    const norm = normalizeDeezerTrack(item);
    if (norm) tracks.push(norm);
    if (item.artist?.id && item.artist?.name) {
      const na = normalizeMatchKey(item.artist.name);
      const nq = normalizeMatchKey(effectiveMatchQuery);
      if (na === nq || artistNamesMatch(item.artist.name, effectiveMatchQuery) || na.includes(nq)) {
        upsertArtistCandidate(
          String(item.artist.id),
          item.artist.name,
          item.artist.picture_big || item.artist.picture_medium || '',
          25000,
          'dz',
          false,
        );
      }
    }
  }

  for (const a of artistJson?.data ?? []) {
    if (!a.id || !a.name) continue;
    upsertArtistCandidate(
      String(a.id),
      a.name,
      a.picture_big || a.picture_medium || '/src/assets/images/cover_midnight_synth_1797270672135.jpg',
      a.nb_fan || 0,
      'dz',
      true,
    );
  }

  const normQuery = normalizeMatchKey(effectiveMatchQuery);
  if (hasLeadingArticle && rawArtistsById.size < 3) {
    const encNoArt = encodeURIComponent(qNoArticle);
    const [dzNoArt, itNoArt] = await Promise.all([
      fetchDeezerJson<{
        data?: Array<{
          id?: number;
          name?: string;
          picture_big?: string;
          picture_medium?: string;
          nb_fan?: number;
        }>;
      }>(`https://api.deezer.com/search/artist?q=${encNoArt}&limit=15`, 2500, signal),
      fetchItunesJson<{
        results?: Array<{ artistId?: number; artistName?: string; primaryGenreName?: string }>;
      }>(
        `https://itunes.apple.com/search?term=${encNoArt}&media=music&entity=musicArtist&country=ES&limit=10`,
        2500,
        signal,
      ),
    ]);
    for (const a of dzNoArt?.data ?? []) {
      if (!a.id || !a.name) continue;
      upsertArtistCandidate(
        String(a.id),
        a.name,
        a.picture_big || a.picture_medium || '/src/assets/images/cover_midnight_synth_1797270672135.jpg',
        a.nb_fan || 0,
        'dz',
        true,
      );
    }
    if (itArtistJson?.results && itNoArt?.results) {
      itArtistJson.results.push(...itNoArt.results);
    }
  }

  const hasStrongExactDz = Array.from(rawArtistsById.values()).some(
    (a) =>
      a.source === 'dz' &&
      (normalizeMatchKey(a.name) === normQuery || artistNamesMatch(a.name, effectiveMatchQuery)) &&
      a.monthlyListeners >= 5000,
  );
  if (!hasStrongExactDz) {
    const aliasLabel = await resolveWikidataArtistAlias(q);
    if (aliasLabel) {
      const aj = await fetchDeezerJson<{
        data?: Array<{
          id?: number;
          name?: string;
          picture_big?: string;
          picture_medium?: string;
          nb_fan?: number;
        }>;
      }>(`https://api.deezer.com/search/artist?q=${encodeURIComponent(aliasLabel)}&limit=5`, 2500);
      for (const a of aj?.data ?? []) {
        if (!a.id || !a.name) continue;
        const boostScore = artistNamesMatch(a.name, aliasLabel)
          ? 46000 + Math.round(Math.log10(Math.max(10, a.nb_fan || 1000)) * 1000)
          : scoreArtistRelevance(a.name, q, a.nb_fan || 0);
        rawArtistsById.set(String(a.id), {
          id: String(a.id),
          name: a.name,
          coverUrl:
            a.picture_big ||
            a.picture_medium ||
            '/src/assets/images/cover_midnight_synth_1797270672135.jpg',
          monthlyListeners: a.nb_fan || 5000,
          score: boostScore,
          source: 'dz',
          exactFans: true,
        });
      }
    }
  }

  const seenItIds = new Set<number>();
  const countByArtistName = new Map<string, number>();
  for (const a of rawArtistsById.values()) {
    const k = normalizeArtistKey(a.name);
    if (a.monthlyListeners >= 2000 && a.exactFans) {
      countByArtistName.set(k, (countByArtistName.get(k) || 0) + 1);
    }
  }
  const itArtistsToHydrate: Array<{ artistId: number; artistName: string; genre?: string }> = [];
  for (const ia of itArtistJson?.results ?? []) {
    if (!ia.artistId || !ia.artistName || seenItIds.has(ia.artistId)) continue;
    seenItIds.add(ia.artistId);
    const k = normalizeArtistKey(ia.artistName);
    if (!k) continue;
    const existingSameName = countByArtistName.get(k) || 0;
    if (existingSameName >= 3) continue;
    const na = normalizeMatchKey(ia.artistName);
    if (
      na === normQuery ||
      artistNamesMatch(ia.artistName, effectiveMatchQuery) ||
      na.startsWith(normQuery) ||
      rawArtistsById.size < 6
    ) {
      countByArtistName.set(k, existingSameName + 1);
      itArtistsToHydrate.push({
        artistId: ia.artistId,
        artistName: ia.artistName,
        genre: ia.primaryGenreName && ia.primaryGenreName !== 'Music' ? ia.primaryGenreName : undefined,
      });
    }
    if (itArtistsToHydrate.length >= 5) break;
  }

  if (itArtistsToHydrate.length > 0) {
    await Promise.all(
      itArtistsToHydrate.map(async (ia) => {
        let cover = '/src/assets/images/cover_midnight_synth_1797270672135.jpg';
        const lj = await fetchItunesJson<{
          results?: Array<{ wrapperType?: string; artworkUrl100?: string }>;
        }>(`https://itunes.apple.com/lookup?id=${ia.artistId}&entity=album&country=ES&limit=1`, 2000);
        const col = (lj?.results ?? []).find((r) => r.wrapperType === 'collection' && r.artworkUrl100);
        if (col?.artworkUrl100) cover = col.artworkUrl100.replace('100x100bb', '500x500bb');
        upsertArtistCandidate(
          `it_ar_${ia.artistId}`,
          ia.artistName,
          cover,
          ia.genre ? 600 : 400,
          'it',
          false,
          ia.genre,
        );
      }),
    );
  }

  let discoveredYtBandId: string | null = null;
  if (!hasStrongExactDz && q.length >= 3) {
    const [ytArtists, ytChannels, wd] = await Promise.all([
      searchYouTubeMusicArtists(q),
      searchYouTubeChannelsForMusic(q),
      getWikidataEntityForArtist(effectiveMatchQuery),
    ]);

    for (const ya of ytArtists) {
      upsertArtistCandidate(
        ya.id,
        ya.name,
        ya.coverUrl || '/src/assets/images/cover_midnight_synth_1797270672135.jpg',
        ya.monthlyListeners,
        'yt',
        false,
        'YouTube Music',
      );
    }
    for (const yc of ytChannels) {
      upsertArtistCandidate(
        yc.id,
        yc.name,
        yc.coverUrl || '/src/assets/images/cover_midnight_synth_1797270672135.jpg',
        yc.monthlyListeners,
        'yt',
        false,
        yc.genre || 'Banda / Música',
      );
      if (yc.boost) {
        const curr = rawArtistsById.get(yc.id);
        if (curr) curr.score += yc.boost;
      }
      if (!discoveredYtBandId) discoveredYtBandId = yc.id;
    }

    const spId =
      wd.spotifyArtistId || (await findSpotifyArtistIdViaMusicBrainz(effectiveMatchQuery));
    if (spId) {
      const spData = await fetchSpotifyEmbedArtist(spId);
      if (spData) {
        upsertArtistCandidate(
          spData.artist.id,
          spData.artist.name,
          spData.artist.coverUrl,
          spData.artist.monthlyListeners,
          'sp',
          false,
          'Spotify',
        );
        if (tracks.length === 0) tracks.push(...spData.tracks);
      }
    }
  }

  const majorDzFansByName = new Map<string, number>();
  for (const a of rawArtistsById.values()) {
    if (a.source === 'dz' && a.exactFans) {
      const k = normalizeMatchKey(a.name);
      const curr = majorDzFansByName.get(k) ?? 0;
      if (a.monthlyListeners > curr) majorDzFansByName.set(k, a.monthlyListeners);
    }
  }

  const artists: SearchArtistResult[] = Array.from(rawArtistsById.values())
    .filter((a) => {
      if (a.source === 'dz' && a.exactFans && a.monthlyListeners === 0) {
        const major = majorDzFansByName.get(normalizeMatchKey(a.name)) ?? 0;
        if (major >= 5000) return false;
      }
      return true;
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, 12)
    .map((a) => ({
      id: a.id,
      name: a.name,
      coverUrl: a.coverUrl || '/src/assets/images/cover_midnight_synth_1797270672135.jpg',
      monthlyListeners: a.monthlyListeners > 0 ? a.monthlyListeners : 15000,
      ...(a.genre ? { genre: a.genre } : {}),
    }));

  for (const al of albumJson?.data ?? []) {
    if (!al.id || !al.title) continue;
    const alId = String(al.id);
    const alArtist = al.artist?.name || 'Varios artistas';
    albums.push({
      id: alId,
      name: al.title,
      artist: alArtist,
      coverUrl:
        al.cover_big ||
        al.cover_medium ||
        '/src/assets/images/cover_solar_chill_1797270672355.jpg',
      recordType: classifyReleaseType({
        title: al.title,
        artistName: alArtist,
        dzRecordType: al.record_type,
        dzTrackCount: al.nb_tracks,
      }),
    });
  }

  for (const pl of playlistJson?.data ?? []) {
    if (!pl.id || !pl.title) continue;
    playlists.push({
      id: `dz_pl_${pl.id}`,
      name: pl.title,
      owner: pl.user?.name || 'Comunidad',
      coverUrl:
        pl.picture_big ||
        pl.picture_medium ||
        '/src/assets/images/cover_latin_groove_1797270671409.jpg',
      trackCount: pl.nb_tracks || 0,
    });
  }

  if (tracks.length === 0) {
    const itunesJson = await fetchItunesJson<{
      results?: Array<{
        trackId?: number;
        trackName?: string;
        artistName?: string;
        collectionId?: number;
        collectionName?: string;
        trackTimeMillis?: number;
        artworkUrl100?: string;
        previewUrl?: string;
        primaryGenreName?: string;
        trackExplicitness?: string;
      }>;
    }>(
      `https://itunes.apple.com/search?term=${encoded}&media=music&entity=song&country=ES&limit=20`,
      3500,
      signal,
    );
    for (const item of itunesJson?.results ?? []) {
      if (!item.trackId || !item.trackName) continue;
      const artist = item.artistName || 'Artista';
      const { bpm, keyIndex } = deterministicAudioSeed(`${item.trackName}:${artist}`);
      const cover = item.artworkUrl100
        ? item.artworkUrl100.replace('100x100bb', '500x500bb')
        : '/src/assets/images/cover_urban_pulse_1797270673507.jpg';
      const track: Track = {
        id: `it_tr_${item.trackId}`,
        title: item.trackName.slice(0, 200),
        artist: artist.slice(0, 200),
        album: (item.collectionName || 'Sencillo').slice(0, 200),
        durationMs: Math.min(3600000, Math.max(1000, item.trackTimeMillis || 195000)),
        coverUrl: cover,
        genre: item.primaryGenreName || 'Pop',
        source: 'spotify',
        bpm,
        keyIndex,
      };
      if (item.collectionId) track.albumId = `it_al_${item.collectionId}`;
      if (item.previewUrl) track.previewUrl = item.previewUrl;
      if (item.trackExplicitness === 'explicit') track.explicit = true;
      tracks.push(track);
    }
  }

  if (tracks.length < 3 && discoveredYtBandId) {
    const chCat = await fetchYouTubeChannelRssCatalog(discoveredYtBandId.replace(/^yt_ar_/, ''));
    if (chCat?.tracks.length) tracks.push(...chCat.tracks.slice(0, 6));
  }

  const payload = { tracks, artists, albums, playlists };
  if (tracks.length > 0 || artists.length > 0 || albums.length > 0) {
    searchCache.set(cacheKey, { ts: Date.now(), data: payload });
  }
  return payload;
}

export async function fetchRecommendedStylesNative(): Promise<RecommendedStyleGroup[]> {
  if (
    recommendedStylesCache.styles.length > 0 &&
    Date.now() - recommendedStylesCache.ts < 6 * 60 * 60 * 1000
  ) {
    return recommendedStylesCache.styles;
  }

  const styleConfigs = [
    { id: 'rock', label: 'Rock', queries: ['rock', 'rock español'] },
    { id: 'pop', label: 'Pop y Éxitos', queries: ['pop', 'pop español exitos'] },
    { id: 'urbano', label: 'Urbano y Hip-Hop', queries: ['rap hip hop', 'urbano español'] },
    { id: 'reggaeton', label: 'Reguetón', queries: ['reggaeton', 'perreo reggaeton'] },
    { id: 'latino', label: 'Latino', queries: ['exitos latinos', 'latin hits'] },
    { id: 'trap', label: 'Trap y Drill', queries: ['trap español', 'trap hip hop'] },
    { id: 'indie', label: 'Indie y Alternativo', queries: ['indie', 'indie español'] },
    { id: 'electronica', label: 'Electrónica y Dance', queries: ['electronica', 'electronic dance'] },
    { id: 'house-techno', label: 'House y Techno', queries: ['house music', 'techno'] },
    { id: 'metal', label: 'Heavy y Metal', queries: ['metal', 'heavy metal rock'] },
    { id: 'punk', label: 'Punk y Hardcore', queries: ['punk rock', 'pop punk'] },
    { id: 'rnb-soul', label: 'R&B y Soul', queries: ['rnb soul', 'neo soul'] },
    { id: 'funk-disco', label: 'Funk y Disco', queries: ['funk disco', 'nu disco'] },
    { id: 'jazz', label: 'Jazz', queries: ['jazz', 'smooth jazz'] },
    { id: 'blues', label: 'Blues', queries: ['blues', 'electric blues'] },
    { id: 'clasica', label: 'Clásica', queries: ['musica clasica', 'classical music'] },
    { id: 'flamenco', label: 'Flamenco y Rumba', queries: ['flamenco', 'rumba española'] },
    { id: 'salsa-bachata', label: 'Salsa y Bachata', queries: ['salsa', 'bachata'] },
    { id: 'reggae-ska', label: 'Reggae y Ska', queries: ['reggae', 'ska rock'] },
    { id: 'country-folk', label: 'Folk y Country', queries: ['folk', 'country music'] },
    { id: 'acustico', label: 'Acústico, Chill y Relax', queries: ['acoustic chill', 'chill relax'] },
    { id: 'lofi-focus', label: 'Lo-Fi y Concentración', queries: ['lofi beats', 'study focus'] },
    { id: 'bandas-sonoras', label: 'Bandas Sonoras', queries: ['soundtrack', 'cine bandas sonoras'] },
    { id: 'retro-80s-90s', label: 'Clásicos 80s y 90s', queries: ['80s hits', '90s hits'] },
    { id: 'kpop', label: 'K-Pop y J-Pop', queries: ['kpop', 'jpop'] },
    { id: 'infantil', label: 'Infantil y Familia', queries: ['musica infantil', 'disney songs'] },
  ];

  const isSeasonalNoise = (title: string) =>
    /\b(christmas|weihnacht|navidad|no[eë]l|xmas|holiday|feliz navidad)\b/i.test(title);

  const fetchStyleGroup = async (cfg: (typeof styleConfigs)[number]): Promise<RecommendedStyleGroup> => {
    const responses = await Promise.all(
      cfg.queries.map((q) =>
        fetchDeezerJson<{
          data?: Array<{
            id?: number;
            title?: string;
            nb_tracks?: number;
            picture_big?: string;
            picture_medium?: string;
            user?: { name?: string };
          }>;
        }>(`https://api.deezer.com/search/playlist?q=${encodeURIComponent(q)}&limit=25`, 3200),
      ),
    );
    const combined = responses
      .flatMap((dz) => dz?.data ?? [])
      .filter(
        (p) =>
          Boolean(p.id && p.title) &&
          (p.nb_tracks || 0) >= 12 &&
          Boolean(p.picture_big || p.picture_medium) &&
          !isSeasonalNoise(p.title || ''),
      )
      .sort((a, b) => (b.nb_tracks || 0) - (a.nb_tracks || 0));

    const seenIds = new Set<number>();
    const seenNames = new Set<string>();
    const playlists: SearchPlaylistResult[] = [];
    for (const p of combined) {
      if (!p.id || !p.title || seenIds.has(p.id)) continue;
      const cover = p.picture_big || p.picture_medium || '';
      const normTitle = normalizeMatchKey(p.title);
      if (!cover || !normTitle || seenNames.has(normTitle)) continue;
      seenIds.add(p.id);
      seenNames.add(normTitle);
      playlists.push({
        id: `dz_pl_${p.id}`,
        name: p.title,
        owner: p.user?.name || 'Comunidad',
        coverUrl: cover,
        trackCount: p.nb_tracks || 0,
      });
      if (playlists.length >= 6) break;
    }
    return { id: cfg.id, label: cfg.label, playlists };
  };

  const styles: RecommendedStyleGroup[] = [];
  const batchSize = 6;
  for (let i = 0; i < styleConfigs.length; i += batchSize) {
    const batch = styleConfigs.slice(i, i + batchSize);
    const batchRes = await Promise.all(batch.map(fetchStyleGroup));
    styles.push(...batchRes);
  }

  const nonEmpty = styles.filter((s) => s.playlists.length > 0);
  if (nonEmpty.length > 0) {
    recommendedStylesCache.ts = Date.now();
    recommendedStylesCache.styles = nonEmpty;
  }
  return nonEmpty;
}

export async function fetchNewReleasesNative(
  artistsInput: Array<string | ArtistReleaseHint>,
  stylesInput: string[],
  signal?: AbortSignal,
): Promise<NewReleaseItem[]> {
  const artistHints: ArtistReleaseHint[] = [];
  const seenHintNames = new Set<string>();
  for (const entry of artistsInput) {
    const obj: ArtistReleaseHint =
      typeof entry === 'string'
        ? { name: entry.trim() }
        : {
            name: (entry?.name || '').trim(),
            artistId: entry?.artistId?.trim() || undefined,
            genres: Array.isArray(entry?.genres) ? entry.genres.filter(Boolean).slice(0, 6) : [],
            knownAlbums: Array.isArray(entry?.knownAlbums)
              ? entry.knownAlbums.filter(Boolean).slice(0, 12)
              : [],
            knownTracks: Array.isArray(entry?.knownTracks)
              ? entry.knownTracks.filter(Boolean).slice(0, 12)
              : [],
          };
    const key = normalizeMatchKey(obj.name);
    if (obj.name.length <= 1 || !key || seenHintNames.has(key)) continue;
    seenHintNames.add(key);
    artistHints.push(obj);
    if (artistHints.length >= 8) break;
  }

  const rawStyles = stylesInput.filter((s) => s.trim().length > 1).slice(0, 5);

  const cacheKey = `${artistHints
    .map((h) => `${normalizeMatchKey(h.name)}#${h.artistId || ''}`)
    .sort()
    .join('|')}::${rawStyles.map(normalizeMatchKey).sort().join('|')}`;
  const cached = newReleasesCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < 15 * 60 * 1000) return cached.items;

  const DEEZER_GENRE_STYLE: Record<number, string> = {
    152: 'Rock',
    132: 'Pop',
    85: 'Indie',
    116: 'Urbano',
    106: 'Electrónica',
    113: 'Dance',
    464: 'Metal',
    466: 'Acústico',
    129: 'Jazz',
    197: 'Latino',
    144: 'Reggae',
    165: 'R&B',
  };

  const STYLE_SEARCH_MAP: Array<{ match: RegExp; label: string; query: string }> = [
    { match: /rock|punk|grunge/i, label: 'Rock', query: 'rock español' },
    { match: /indie|alternativ/i, label: 'Indie', query: 'indie español' },
    { match: /pop|balada|cantautor/i, label: 'Pop', query: 'pop español' },
    { match: /metal|heavy|thrash|hard rock/i, label: 'Metal', query: 'heavy metal' },
    { match: /urban|rap|hip/i, label: 'Urbano', query: 'rap urbano español' },
    { match: /electr|dance|house|techno/i, label: 'Electrónica', query: 'electronic dance' },
    { match: /latin|reggaet|salsa|cumbia|mestiz/i, label: 'Latino', query: 'musica latina' },
    { match: /ac[uú]stic|folk|jazz|chill|relax/i, label: 'Acústico y Jazz', query: 'acoustic jazz' },
  ];

  const resolveStyleMeta = (input: string) => {
    for (const entry of STYLE_SEARCH_MAP) {
      if (entry.match.test(input)) return { label: entry.label, query: entry.query };
    }
    return { label: input, query: input };
  };

  const currentYear = new Date().getFullYear();
  const inferredStyles = new Set<string>(rawStyles);
  const followedItems: NewReleaseItem[] = [];
  const styleItems: NewReleaseItem[] = [];
  const seenKey = new Set<string>();

  const pushUnique = (target: NewReleaseItem[], item: NewReleaseItem) => {
    if (!item.title || !item.artist || !item.coverUrl) return;
    const key = `${normalizeMatchKey(item.title)}::${normalizeMatchKey(item.artist)}`;
    if (!key || seenKey.has(key)) return;
    seenKey.add(key);
    target.push(item);
  };

  type DzAlbumRow = {
    id?: number;
    title?: string;
    cover_big?: string;
    cover_medium?: string;
    release_date?: string;
    record_type?: string;
    genre_id?: number;
  };

  await Promise.all(
    artistHints.map(async (hint) => {
      const artistName = hint.name;
      const knownAlbumKeys = new Set<string>();
      for (const a of hint.knownAlbums ?? []) {
        const k1 = normalizeMatchKey(a);
        const k2 = normalizeMatchKey(stripEditionTags(a));
        if (k1.length >= 2) knownAlbumKeys.add(k1);
        if (k2.length >= 2) knownAlbumKeys.add(k2);
      }
      const knownTrackKeys = new Set<string>();
      for (const t of hint.knownTracks ?? []) {
        const k1 = normalizeMatchKey(t);
        const k2 = normalizeMatchKey(cleanLyricsTrackTitle(t) || t);
        if (k1.length >= 2) knownTrackKeys.add(k1);
        if (k2.length >= 2) knownTrackKeys.add(k2);
      }
      const knownGenreKeys = new Set(
        (hint.genres ?? []).map((g) => normalizeMatchKey(g)).filter((k) => k.length >= 2),
      );

      // Enrich hints from Spotify Artist ID if available
      if (hint.artistId?.startsWith('sp_ar_')) {
        const sp = await fetchSpotifyEmbedArtist(hint.artistId.replace(/^sp_ar_/, '')).catch(
          () => null,
        );
        if (sp) {
          for (const t of sp.tracks.slice(0, 10)) {
            const k1 = normalizeMatchKey(t.title);
            const k2 = normalizeMatchKey(cleanLyricsTrackTitle(t.title) || t.title);
            if (k1.length >= 2) knownTrackKeys.add(k1);
            if (k2.length >= 2) knownTrackKeys.add(k2);
          }
          for (const a of sp.albums.slice(0, 10)) {
            const k1 = normalizeMatchKey(a.name);
            const k2 = normalizeMatchKey(stripEditionTags(a.name));
            if (k1.length >= 2) knownAlbumKeys.add(k1);
            if (k2.length >= 2) knownAlbumKeys.add(k2);
          }
        }
      }

      // Enrich hints from YouTube Channel ID if available
      if (hint.artistId?.startsWith('yt_ar_')) {
        const ytCatalog = await fetchYouTubeChannelRssCatalog(hint.artistId.replace(/^yt_ar_/, '')).catch(
          () => null,
        );
        if (ytCatalog) {
          for (const tr of ytCatalog.tracks.slice(0, 10)) {
            const k1 = normalizeMatchKey(tr.title);
            const k2 = normalizeMatchKey(cleanLyricsTrackTitle(tr.title) || tr.title);
            if (k1.length >= 2) knownTrackKeys.add(k1);
            if (k2.length >= 2) knownTrackKeys.add(k2);
          }
        }
      }

      const emitDzAlbums = (resolvedName: string, albums: DzAlbumRow[]): number => {
        const sorted = albums
          .filter((a) => Boolean(a.id && a.title && a.release_date))
          .sort((a, b) => (b.release_date || '').localeCompare(a.release_date || ''));
        let picked = 0;
        for (const al of sorted) {
          if (al.genre_id && DEEZER_GENRE_STYLE[al.genre_id]) {
            inferredStyles.add(DEEZER_GENRE_STYLE[al.genre_id]);
          }
          const yr = al.release_date ? Number(al.release_date.slice(0, 4)) : undefined;
          pushUnique(followedItems, {
            id: String(al.id),
            title: al.title || '',
            artist: resolvedName || artistName,
            coverUrl: al.cover_big || al.cover_medium || '',
            releaseDate: al.release_date || '',
            year: yr && !Number.isNaN(yr) ? yr : undefined,
            recordType: classifyReleaseType({ title: al.title || '', dzRecordType: al.record_type }),
            styleLabel: 'Sigues a este artista',
            sourceType: 'followed',
          });
          picked += 1;
          if (picked >= 2) break;
        }
        return picked;
      };

      // 1) Direct Deezer Artist ID lookup (guaranteed exact artist, never fall back to homonyms)
      const explicitDzId =
        hint.artistId && /^\d+$/.test(hint.artistId)
          ? hint.artistId
          : hint.artistId?.startsWith('dz_ar_')
            ? hint.artistId.slice(6)
            : '';
      if (explicitDzId) {
        const [dzArtist, dzAlbums] = await Promise.all([
          fetchDeezerJson<{ id?: number; name?: string }>(
            `https://api.deezer.com/artist/${explicitDzId}`,
            3000,
            signal,
          ),
          fetchDeezerJson<{ data?: DzAlbumRow[] }>(
            `https://api.deezer.com/artist/${explicitDzId}/albums?limit=25`,
            3500,
            signal,
          ),
        ]);
        if (dzArtist?.id && artistNamesMatch(dzArtist.name || artistName, artistName)) {
          emitDzAlbums(dzArtist.name || artistName, dzAlbums?.data ?? []);
        }
        return;
      }

      // 2) Direct iTunes Artist ID lookup (guaranteed exact artist, never fall back to homonyms)
      if (hint.artistId?.startsWith('it_ar_')) {
        const itId = hint.artistId.slice(6);
        const itLookup = await fetchItunesJson<{
          results?: Array<{
            wrapperType?: string;
            artistId?: number;
            collectionId?: number;
            collectionName?: string;
            artistName?: string;
            artworkUrl100?: string;
            releaseDate?: string;
            primaryGenreName?: string;
            trackCount?: number;
          }>;
        }>(
          `https://itunes.apple.com/lookup?id=${encodeURIComponent(itId)}&entity=album&country=es&limit=25`,
          3500,
          signal,
        );
        const albums = (itLookup?.results ?? [])
          .filter(
            (r) =>
              r.collectionId &&
              r.collectionName &&
              r.artistName &&
              artistNamesMatch(r.artistName, artistName),
          )
          .sort((a, b) => (b.releaseDate || '').localeCompare(a.releaseDate || ''));
        for (const al of albums.slice(0, 2)) {
          if (al.primaryGenreName) inferredStyles.add(al.primaryGenreName);
          const rel = (al.releaseDate || '').slice(0, 10);
          const yr = rel ? Number(rel.slice(0, 4)) : undefined;
          pushUnique(followedItems, {
            id: `it_al_${al.collectionId}`,
            title: al.collectionName || '',
            artist: al.artistName || artistName,
            coverUrl: (al.artworkUrl100 || '').replace('100x100bb', '600x600bb'),
            releaseDate: rel,
            year: yr && !Number.isNaN(yr) ? yr : undefined,
            recordType: classifyReleaseType({
              title: al.collectionName || '',
              dzTrackCount: al.trackCount,
            }),
            styleLabel: 'Sigues a este artista',
            sourceType: 'followed',
          });
        }
        return;
      }

      const hasAlbumOrTrackEvidence = knownAlbumKeys.size > 0 || knownTrackKeys.size > 0;
      const isYoutubeChannelOnly = Boolean(hint.artistId?.startsWith('yt_ar_')) && !hasAlbumOrTrackEvidence;
      if (isYoutubeChannelOnly) {
        return;
      }

      // 3) Strictly disambiguated Deezer artist search (rejects homonyms cleanly)
      const targetNorm = normalizeMatchKey(artistName);
      const dzSearch = await fetchDeezerJson<{
        data?: Array<{ id?: number; name?: string; nb_fan?: number }>;
      }>(`https://api.deezer.com/search/artist?q=${encodeURIComponent(artistName)}&limit=15`, 3000, signal);
      const matchingCandidates = (dzSearch?.data ?? [])
        .filter((c) => Boolean(c.id && c.name && artistNamesMatch(c.name, artistName)))
        .sort((a, b) => {
          const ae = normalizeMatchKey(a.name || '') === targetNorm ? 1 : 0;
          const be = normalizeMatchKey(b.name || '') === targetNorm ? 1 : 0;
          if (ae !== be) return be - ae;
          return (b.nb_fan || 0) - (a.nb_fan || 0);
        })
        .slice(0, 6);

      if (matchingCandidates.length > 0) {
        const evaluated = await Promise.all(
          matchingCandidates.map(async (cand) => {
            const [dzAlbums, dzTop] = await Promise.all([
              fetchDeezerJson<{ data?: DzAlbumRow[] }>(
                `https://api.deezer.com/artist/${cand.id}/albums?limit=40`,
                3500,
                signal,
              ),
              knownTrackKeys.size > 0
                ? fetchDeezerJson<{ data?: Array<{ title?: string }> }>(
                    `https://api.deezer.com/artist/${cand.id}/top?limit=15`,
                    3000,
                    signal,
                  )
                : Promise.resolve(null),
            ]);
            const albums = dzAlbums?.data ?? [];
            const exactName = normalizeMatchKey(cand.name || '') === targetNorm;
            let albumMatches = 0;
            let trackMatches = 0;
            let genreMatches = 0;

            for (const al of albums) {
              const a1 = normalizeMatchKey(al.title || '');
              const a2 = normalizeMatchKey(stripEditionTags(al.title || ''));
              if ((a1 && knownAlbumKeys.has(a1)) || (a2 && knownAlbumKeys.has(a2))) {
                albumMatches += 1;
              }
              const styleName = al.genre_id ? DEEZER_GENRE_STYLE[al.genre_id] : undefined;
              if (styleName && knownGenreKeys.size > 0) {
                const stNorm = normalizeMatchKey(styleName);
                for (const kg of knownGenreKeys) {
                  if (kg.includes(stNorm) || stNorm.includes(kg)) {
                    genreMatches += 1;
                    break;
                  }
                }
              }
            }
            for (const tr of dzTop?.data ?? []) {
              const t1 = normalizeMatchKey(tr.title || '');
              const t2 = normalizeMatchKey(cleanLyricsTrackTitle(tr.title || '') || tr.title || '');
              if ((t1 && knownTrackKeys.has(t1)) || (t2 && knownTrackKeys.has(t2))) {
                trackMatches += 1;
              }
            }

            const verified = hasAlbumOrTrackEvidence
              ? albumMatches > 0 || trackMatches > 0
              : knownGenreKeys.size > 0
                ? genreMatches > 0 && exactName
                : exactName && matchingCandidates.length === 1;

            let score = (albumMatches + trackMatches) * 1000 + genreMatches * 250;
            if (exactName) score += 40;
            score += Math.log10(Math.max(10, cand.nb_fan || 0)) * 25;
            if (albums.length === 0) score -= 500;
            return { cand, albums, score, verified };
          }),
        );
        const verifiedDz = evaluated
          .filter((e) => e.verified && e.albums.length > 0)
          .sort((a, b) => b.score - a.score);
        if (verifiedDz[0]) {
          if (emitDzAlbums(verifiedDz[0].cand.name || artistName, verifiedDz[0].albums) > 0) return;
        }
      }

      // 4) Strict iTunes fallback grouped by artistId (zero homonyms allowed!)
      const it = await fetchItunesJson<{
        results?: Array<{
          artistId?: number;
          collectionId?: number;
          collectionName?: string;
          artistName?: string;
          artworkUrl100?: string;
          releaseDate?: string;
          primaryGenreName?: string;
          trackCount?: number;
        }>;
      }>(
        `https://itunes.apple.com/search?term=${encodeURIComponent(
          artistName,
        )}&entity=album&attribute=artistTerm&country=es&limit=30`,
        3200,
        signal,
      );
      const byItArtist = new Map<
        number,
        Array<NonNullable<NonNullable<typeof it>['results']>[number]>
      >();
      for (const r of it?.results ?? []) {
        if (
          !r.artistId ||
          !r.collectionId ||
          !r.collectionName ||
          !r.artistName ||
          !artistNamesMatch(r.artistName, artistName)
        ) {
          continue;
        }
        const bucket = byItArtist.get(r.artistId) ?? [];
        bucket.push(r);
        byItArtist.set(r.artistId, bucket);
      }
      if (byItArtist.size === 0) return;

      const itTrackMatchByArtistId = new Map<number, number>();
      if (knownTrackKeys.size > 0) {
        const candidateItIds = Array.from(byItArtist.entries())
          .sort((a, b) => b[1].length - a[1].length)
          .slice(0, 3)
          .map(([id]) => id);
        await Promise.all(
          candidateItIds.map(async (itAid) => {
            const songLookup = await fetchItunesJson<{
              results?: Array<{ trackName?: string; wrapperType?: string }>;
            }>(
              `https://itunes.apple.com/lookup?id=${itAid}&entity=song&country=es&limit=15`,
              2600,
              signal,
            );
            let tm = 0;
            for (const row of songLookup?.results ?? []) {
              if (!row.trackName) continue;
              const t1 = normalizeMatchKey(row.trackName);
              const t2 = normalizeMatchKey(cleanLyricsTrackTitle(row.trackName) || row.trackName);
              if ((t1 && knownTrackKeys.has(t1)) || (t2 && knownTrackKeys.has(t2))) tm += 1;
            }
            itTrackMatchByArtistId.set(itAid, tm);
          }),
        );
      }

      let bestItGroup: Array<NonNullable<NonNullable<typeof it>['results']>[number]> = [];
      let bestItScore = -Infinity;
      for (const [itAid, group] of byItArtist.entries()) {
        const sampleArtist = group[0]?.artistName || '';
        const exactName = normalizeMatchKey(sampleArtist) === targetNorm;
        let albumMatches = 0;
        let genreMatches = 0;
        for (const al of group) {
          const a1 = normalizeMatchKey(al.collectionName || '');
          const a2 = normalizeMatchKey(stripEditionTags(al.collectionName || ''));
          if ((a1 && knownAlbumKeys.has(a1)) || (a2 && knownAlbumKeys.has(a2))) {
            albumMatches += 1;
          }
          const gNorm = normalizeMatchKey(al.primaryGenreName || '');
          if (gNorm && knownGenreKeys.size > 0) {
            for (const kg of knownGenreKeys) {
              if (kg.includes(gNorm) || gNorm.includes(kg)) {
                genreMatches += 1;
                break;
              }
            }
          }
        }
        const trackMatches = itTrackMatchByArtistId.get(itAid) || 0;
        const verified = hasAlbumOrTrackEvidence
          ? albumMatches > 0 || trackMatches > 0
          : knownGenreKeys.size > 0
            ? genreMatches > 0 && exactName
            : exactName && byItArtist.size === 1 && matchingCandidates.length <= 1;

        if (!verified) continue;
        const s = (albumMatches + trackMatches) * 1000 + genreMatches * 250 + group.length * 15;
        if (s > bestItScore) {
          bestItScore = s;
          bestItGroup = group;
        }
      }
      if (bestItGroup.length === 0) return;

      const itSorted = [...bestItGroup].sort((a, b) =>
        (b.releaseDate || '').localeCompare(a.releaseDate || ''),
      );
      for (const al of itSorted.slice(0, 2)) {
        if (al.primaryGenreName) inferredStyles.add(al.primaryGenreName);
        const rel = (al.releaseDate || '').slice(0, 10);
        const yr = rel ? Number(rel.slice(0, 4)) : undefined;
        pushUnique(followedItems, {
          id: `it_al_${al.collectionId}`,
          title: al.collectionName || '',
          artist: al.artistName || artistName,
          coverUrl: (al.artworkUrl100 || '').replace('100x100bb', '600x600bb'),
          releaseDate: rel,
          year: yr && !Number.isNaN(yr) ? yr : undefined,
          recordType: classifyReleaseType({
            title: al.collectionName || '',
            dzTrackCount: al.trackCount,
          }),
          styleLabel: 'Sigues a este artista',
          sourceType: 'followed',
        });
      }
    }),
  );

  const isHomonymOfFollowed = (itemArtist: string): boolean =>
    artistHints.some((h) => artistNamesMatch(itemArtist, h.name));

  const activeStyleSeeds = Array.from(inferredStyles).slice(0, 4);
  if (activeStyleSeeds.length === 0) activeStyleSeeds.push('Rock', 'Pop', 'Indie', 'Latino');
  const seenQueries = new Set<string>();
  const uniqueStyleQueries = activeStyleSeeds.map(resolveStyleMeta).filter((sq) => {
    if (seenQueries.has(sq.query)) return false;
    seenQueries.add(sq.query);
    return true;
  });

  await Promise.all([
    ...uniqueStyleQueries.slice(0, 3).map(async (sq) => {
      const it = await fetchItunesJson<{
        results?: Array<{
          collectionId?: number;
          collectionName?: string;
          artistName?: string;
          artworkUrl100?: string;
          releaseDate?: string;
          trackCount?: number;
        }>;
      }>(
        `https://itunes.apple.com/search?term=${encodeURIComponent(
          sq.query,
        )}&entity=album&country=es&limit=18`,
        3500,
        signal,
      );
      const recent = (it?.results ?? [])
        .filter((r) => {
          if (!r.collectionId || !r.collectionName || !r.artistName) return false;
          if (/various artists|varios artistas/i.test(r.artistName)) return false;
          if (isHomonymOfFollowed(r.artistName)) return false;
          const yr = Number((r.releaseDate || '').slice(0, 4));
          return !Number.isNaN(yr) && yr >= currentYear - 2;
        })
        .sort((a, b) => (b.releaseDate || '').localeCompare(a.releaseDate || ''));
      for (const al of recent.slice(0, 4)) {
        const rel = (al.releaseDate || '').slice(0, 10);
        const yr = rel ? Number(rel.slice(0, 4)) : undefined;
        pushUnique(styleItems, {
          id: `it_al_${al.collectionId}`,
          title: al.collectionName || '',
          artist: al.artistName || '',
          coverUrl: (al.artworkUrl100 || '').replace('100x100bb', '600x600bb'),
          releaseDate: rel,
          year: yr && !Number.isNaN(yr) ? yr : undefined,
          recordType: classifyReleaseType({
            title: al.collectionName || '',
            dzTrackCount: al.trackCount,
          }),
          styleLabel: sq.label,
          sourceType: 'style',
        });
      }
    }),
    fetchItunesJson<{
      feed?: {
        entry?: Array<{
          id?: { attributes?: { ['im:id']?: string } };
          ['im:name']?: { label?: string };
          ['im:artist']?: { label?: string };
          ['im:image']?: Array<{ label?: string }>;
          ['im:releaseDate']?: { label?: string };
          category?: { attributes?: { label?: string } };
        }>;
      };
    }>('https://itunes.apple.com/es/rss/topalbums/limit=25/json', 3500, signal).then((rss) => {
      const entries = (rss?.feed?.entry ?? [])
        .filter((e) => {
          const artist = e['im:artist']?.label || '';
          if (/varios artistas|various artists/i.test(artist)) return false;
          if (isHomonymOfFollowed(artist)) return false;
          const yr = Number((e['im:releaseDate']?.label || '').slice(0, 4));
          return !Number.isNaN(yr) && yr >= currentYear - 1;
        })
        .sort((a, b) =>
          (b['im:releaseDate']?.label || '').localeCompare(a['im:releaseDate']?.label || ''),
        );
      for (const e of entries.slice(0, 6)) {
        const cid = e.id?.attributes?.['im:id'];
        const imgs = e['im:image'] ?? [];
        const cover = imgs[imgs.length - 1]?.label || imgs[0]?.label || '';
        const rel = (e['im:releaseDate']?.label || '').slice(0, 10);
        const yr = rel ? Number(rel.slice(0, 4)) : undefined;
        const genre = e.category?.attributes?.label || 'Novedad';
        if (!cid) continue;
        pushUnique(styleItems, {
          id: `it_al_${cid}`,
          title: e['im:name']?.label || '',
          artist: e['im:artist']?.label || '',
          coverUrl: cover.replace(/\/\d+x\d+bb/, '/600x600bb'),
          releaseDate: rel,
          year: yr && !Number.isNaN(yr) ? yr : undefined,
          recordType: classifyReleaseType({ title: e['im:name']?.label || '' }),
          styleLabel: genre,
          sourceType: 'style',
        });
      }
    }),
  ]);

  followedItems.sort((a, b) => b.releaseDate.localeCompare(a.releaseDate));
  styleItems.sort((a, b) => b.releaseDate.localeCompare(a.releaseDate));
  const items = [...followedItems, ...styleItems].slice(0, 18);
  newReleasesCache.set(cacheKey, { ts: Date.now(), items });
  return items;
}

export async function fetchArtistInfoNative(rawName: string): Promise<ArtistBioMetadata> {
  const primaryName = rawName.split(/,|\bfeat\.?\b|\bft\.?\b|\s&\s|\sx\s/i)[0].trim() || rawName;
  const [bioInfo, dzSearch] = await Promise.all([
    getArtistBioInfoNative(primaryName),
    fetchDeezerJson<{
      data?: Array<{ id?: number; name?: string; picture_big?: string; nb_fan?: number }>;
    }>(`https://api.deezer.com/search/artist?q=${encodeURIComponent(primaryName)}&limit=5`, 2500),
  ]);
  const targetNorm = normalizeMatchKey(primaryName);
  const candidates = dzSearch?.data ?? [];
  const matchedDz =
    candidates
      .filter((c) => normalizeMatchKey(c.name || '') === targetNorm)
      .sort((a, b) => (b.nb_fan || 0) - (a.nb_fan || 0))[0] ??
    candidates
      .filter((c) => c.name && artistNamesMatch(c.name, primaryName))
      .sort((a, b) => (b.nb_fan || 0) - (a.nb_fan || 0))[0];

  return {
    name: matchedDz?.name || primaryName,
    coverUrl: matchedDz?.picture_big || undefined,
    monthlyListeners: matchedDz?.nb_fan || undefined,
    bio: bioInfo.bio,
    description: bioInfo.description,
    genres: bioInfo.genres,
    wikiUrl: bioInfo.wikiUrl,
  };
}

function parseLrcText(lrc: string): LyricLine[] {
  let offsetMs = 0;
  const rawLines = lrc.split(/\r?\n/);
  for (const rawLine of rawLines) {
    const offsetMatch = rawLine.match(/\[offset:\s*([+-]?\d+)\s*\]/i);
    if (offsetMatch) {
      offsetMs = Number(offsetMatch[1]) || 0;
      break;
    }
  }
  const offsetSec = offsetMs / 1000;

  const lines: LyricLine[] = [];
  for (const rawLine of rawLines) {
    const matches = Array.from(rawLine.matchAll(/\[(\d{1,2}):(\d{2})(?:\.(\d{1,3}))?\]/g));
    if (matches.length === 0) continue;
    const text = rawLine.replace(/\[[^\]]+\]/g, '').trim();
    if (!text) continue;
    for (const m of matches) {
      const mins = Number(m[1]);
      const secs = Number(m[2]);
      const msPart = m[3] ? Number(m[3].padEnd(3, '0')) / 1000 : 0;
      const timeSec = Math.max(0, Math.round((mins * 60 + secs + msPart + offsetSec) * 100) / 100);
      lines.push({ timeSec, text });
    }
  }
  return lines.sort((a, b) => a.timeSec - b.timeSec);
}

export async function fetchLyricsNative(
  title: string,
  artist: string,
  album?: string,
  durationSec?: number,
): Promise<{ synced: boolean; lines: LyricLine[]; plainLines: string[] }> {
  const cleanTitle = cleanLyricsTrackTitle(title) || title;
  const primaryArtist = artist.split(/,|\bfeat\.?\b|\bft\.?\b/i)[0].trim() || artist;
  const roundedDur = durationSec && durationSec > 35 ? Math.round(durationSec) : 0;
  const cacheKey = `${normalizeMatchKey(primaryArtist)}::${normalizeMatchKey(cleanTitle)}::${roundedDur > 0 ? Math.round(roundedDur / 3) : 0}`;
  const cached = lyricsCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < 24 * 60 * 60 * 1000) return cached.data;

  type LrcRecord = {
    trackName?: string;
    artistName?: string;
    albumName?: string;
    duration?: number;
    syncedLyrics?: string;
    plainLyrics?: string;
  };

  const scoreCandidate = (item: LrcRecord): number => {
    const itT = normalizeMatchKey(cleanLyricsTrackTitle(item.trackName || ''));
    const targetT = normalizeMatchKey(cleanTitle);
    const itA = item.artistName || '';
    const titleExact = itT === targetT;
    const titleLoose =
      !titleExact && (itT.includes(targetT) || targetT.includes(itT)) && itT.length > 0 && targetT.length > 0;
    if (!titleExact && !titleLoose) return -1000;

    const artistMatch =
      artistNamesMatch(itA, primaryArtist) ||
      normalizeArtistKey(itA).includes(normalizeArtistKey(primaryArtist)) ||
      normalizeArtistKey(primaryArtist).includes(normalizeArtistKey(itA));
    if (!artistMatch) return -1000;

    let score = titleExact ? 100 : 50;
    if (album && item.albumName && normalizeMatchKey(item.albumName) === normalizeMatchKey(album)) {
      score += 35;
    }
    if (roundedDur > 0 && typeof item.duration === 'number' && item.duration > 35) {
      const diff = Math.abs(item.duration - roundedDur);
      if (diff <= 1.5) score += 120;
      else if (diff <= 3.5) score += 85;
      else if (diff <= 6) score += 40;
      else if (diff <= 12) score -= 25;
      else score -= 110;
    }
    if (item.syncedLyrics) score += 60;
    else if (item.plainLyrics) score += 10;
    else return -1000;

    // Avoid live/acoustic/remix versions unless explicitly requested in the title
    const rawTarget = title.toLowerCase();
    const rawItem = (item.trackName || '').toLowerCase();
    for (const tag of ['live', 'en vivo', 'directo', 'acoustic', 'acústic', 'remix', 'instrumental', 'karaoke', 'sped up', 'slowed']) {
      if (rawItem.includes(tag) && !rawTarget.includes(tag)) {
        score -= 80;
      }
    }
    return score;
  };

  const tryGet = async (t: string, a: string, al?: string, dur?: number) => {
    const p = new URLSearchParams({ artist_name: a, track_name: t });
    if (al) p.set('album_name', al);
    if (dur && dur > 35) p.set('duration', String(Math.round(dur)));
    return fetchJsonSafe<LrcRecord>(`https://lrclib.net/api/get?${p.toString()}`, { timeoutMs: 2600 });
  };

  const trySearch = async (t: string, a: string): Promise<LrcRecord[]> => {
    const list = await fetchJsonSafe<LrcRecord[]>(
      `https://lrclib.net/api/search?q=${encodeURIComponent(`${t} ${a}`)}`,
      { timeoutMs: 2600 },
    );
    return Array.isArray(list) ? list : [];
  };

  const [exactWithAlbum, exactNoAlbum, searchList] = await Promise.all([
    tryGet(cleanTitle, primaryArtist, album, roundedDur || undefined),
    album ? tryGet(cleanTitle, primaryArtist, undefined, roundedDur || undefined) : Promise.resolve(null),
    trySearch(cleanTitle, primaryArtist),
  ]);

  const candidates: LrcRecord[] = [];
  if (exactWithAlbum && (exactWithAlbum.syncedLyrics || exactWithAlbum.plainLyrics)) {
    candidates.push(exactWithAlbum);
  }
  if (exactNoAlbum && (exactNoAlbum.syncedLyrics || exactNoAlbum.plainLyrics)) {
    candidates.push(exactNoAlbum);
  }
  for (const item of searchList) {
    if (item && (item.syncedLyrics || item.plainLyrics)) candidates.push(item);
  }

  let bestRecord: LrcRecord | null = null;
  let bestScore = 0;
  for (const c of candidates) {
    const sc = scoreCandidate(c);
    if (sc > bestScore) {
      bestScore = sc;
      bestRecord = c;
    }
  }

  const lines = bestRecord?.syncedLyrics ? parseLrcText(bestRecord.syncedLyrics) : [];
  let plainLines = bestRecord?.plainLyrics
    ? bestRecord.plainLyrics.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
    : [];

  if (lines.length === 0 && plainLines.length === 0) {
    const ovh = await fetchJsonSafe<{ lyrics?: string }>(
      `https://api.lyrics.ovh/v1/${encodeURIComponent(primaryArtist)}/${encodeURIComponent(cleanTitle)}`,
      { timeoutMs: 2500 },
    );
    if (ovh?.lyrics) {
      plainLines = ovh.lyrics.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    }
  }

  const result = { synced: lines.length > 0, lines, plainLines };
  lyricsCache.set(cacheKey, { ts: Date.now(), data: result });
  return result;
}

async function buildItunesArtistCatalog(artistQuery: string, explicitItArtistId?: string) {
  let itArtistId = explicitItArtistId;
  let resolvedArtistName = artistQuery;

  if (!itArtistId) {
    const sj = await fetchItunesJson<{ results?: Array<{ artistId?: number; artistName?: string }> }>(
      `https://itunes.apple.com/search?term=${encodeURIComponent(
        artistQuery,
      )}&media=music&entity=musicArtist&country=ES&limit=8`,
      3500,
    );
    const candidates = sj?.results ?? [];
    const targetKey = normalizeMatchKey(artistQuery);
    const picked =
      candidates.find((c) => c.artistName && normalizeMatchKey(c.artistName) === targetKey) ??
      candidates.find((c) => c.artistName && artistNamesMatch(c.artistName, artistQuery)) ??
      candidates[0];
    if (!picked?.artistId) return null;
    itArtistId = String(picked.artistId);
    if (picked.artistName) resolvedArtistName = picked.artistName;
  }

  const [sj, aj, mbTypesMap] = await Promise.all([
    fetchItunesJson<{
      results?: Array<{
        wrapperType?: string;
        artistName?: string;
        trackId?: number;
        trackName?: string;
        collectionId?: number;
        collectionName?: string;
        trackTimeMillis?: number;
        artworkUrl100?: string;
        previewUrl?: string;
        primaryGenreName?: string;
        trackExplicitness?: string;
      }>;
    }>(`https://itunes.apple.com/lookup?id=${itArtistId}&entity=song&country=ES&limit=25`, 4000),
    fetchItunesJson<{ results?: Array<ItunesAlbumRow & { wrapperType?: string }> }>(
      `https://itunes.apple.com/lookup?id=${itArtistId}&entity=album&country=ES&limit=200`,
      4500,
    ),
    getArtistMbSecondaryTypes(resolvedArtistName),
  ]);

  const tracks: Track[] = [];
  const genreCounts = new Map<string, number>();
  for (const item of sj?.results ?? []) {
    if (item.wrapperType === 'artist' && item.artistName) resolvedArtistName = item.artistName;
    if (item.wrapperType !== 'track' || !item.trackId || !item.trackName) continue;
    if (item.primaryGenreName && item.primaryGenreName !== 'Music') {
      genreCounts.set(item.primaryGenreName, (genreCounts.get(item.primaryGenreName) || 0) + 1);
    }
    const trArtist = item.artistName || resolvedArtistName;
    const { bpm, keyIndex } = deterministicAudioSeed(`${item.trackName}:${trArtist}`);
    const cover = item.artworkUrl100
      ? item.artworkUrl100.replace('100x100bb', '500x500bb')
      : '/src/assets/images/cover_urban_pulse_1797270673507.jpg';
    const track: Track = {
      id: `it_tr_${item.trackId}`,
      title: item.trackName.slice(0, 200),
      artist: trArtist.slice(0, 200),
      album: (item.collectionName || 'Sencillo').slice(0, 200),
      durationMs: Math.min(3600000, Math.max(1000, item.trackTimeMillis || 195000)),
      coverUrl: cover,
      genre: item.primaryGenreName || 'Catálogo',
      source: 'spotify',
      bpm,
      keyIndex,
    };
    if (item.collectionId) track.albumId = `it_al_${item.collectionId}`;
    if (item.previewUrl) track.previewUrl = item.previewUrl;
    if (item.trackExplicitness === 'explicit') track.explicit = true;
    tracks.push(track);
  }

  const albumRows: ItunesAlbumRow[] = [];
  for (const r of aj?.results ?? []) {
    if (r.wrapperType === 'collection' && r.collectionName && r.collectionId) {
      albumRows.push(r);
      if (r.primaryGenreName && r.primaryGenreName !== 'Music') {
        genreCounts.set(r.primaryGenreName, (genreCounts.get(r.primaryGenreName) || 0) + 1);
      }
    }
  }

  const itIndex = indexItunesRowsByAlbum(albumRows);
  const albumsMap = new Map<string, SearchAlbumResult>();
  for (const r of albumRows) {
    const idStr = `it_al_${r.collectionId}`;
    const title = r.collectionName!;
    const exactIt = itIndex.exact.get(normalizeMatchKey(title)) ?? [r];
    const baseIt = itIndex.base.get(normalizeMatchKey(stripEditionTags(title))) ?? [];
    const matchedIt = Array.from(new Set([...exactIt, ...baseIt]));
    const mbSec =
      mbTypesMap.get(normalizeMatchKey(title)) ??
      mbTypesMap.get(normalizeMatchKey(stripEditionTags(title))) ??
      [];
    const rType = classifyReleaseType({
      title,
      artistName: resolvedArtistName,
      dzTrackCount: r.trackCount,
      itRows: matchedIt,
      mbSecondaryTypes: mbSec,
    });
    const verified = pickVerifiedAlbumInfo({ title, recordType: rType, itRows: matchedIt });
    albumsMap.set(idStr, {
      id: idStr,
      name: title,
      artist: resolvedArtistName,
      coverUrl: r.artworkUrl100 ? r.artworkUrl100.replace('100x100bb', '500x500bb') : '',
      year: verified.year,
      reissueYear: verified.reissueYear,
      recordType: rType,
      releaseDate: verified.releaseDate,
    });
  }

  if (tracks.length === 0 && albumsMap.size === 0) return null;
  const albums = Array.from(albumsMap.values()).sort((a, b) => {
    const da = a.releaseDate || (a.year ? `${a.year}-01-01` : '0000-00-00');
    const db = b.releaseDate || (b.year ? `${b.year}-01-01` : '0000-00-00');
    return db.localeCompare(da);
  });

  const topGenres = Array.from(genreCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .map(([g]) => g)
    .slice(0, 3);
  const bioInfo = await getArtistBioInfoNative(resolvedArtistName, topGenres);

  return {
    artist: {
      id: `it_ar_${itArtistId}`,
      name: resolvedArtistName,
      coverUrl: albums[0]?.coverUrl || tracks[0]?.coverUrl || '',
      monthlyListeners: 120000,
      bio: bioInfo.bio,
      description: bioInfo.description,
      genres: bioInfo.genres,
      wikiUrl: bioInfo.wikiUrl,
    },
    tracks,
    albums,
  };
}

export async function fetchArtistCatalogNative(rawName: string, rawId = '') {
  const artistCacheKey = `${rawId}::${normalizeMatchKey(rawName)}`;
  const cached = artistCatalogCache.get(artistCacheKey);
  if (cached && Date.now() - cached.ts < 30 * 60 * 1000) return cached.data;

  const primaryName = rawName.split(/,|\bfeat\.?\b|\bft\.?\b|\s&\s|\sx\s/i)[0].trim() || rawName;

  async function findDeezerArtist(queryName: string, excludeId?: number) {
    const json = await fetchDeezerJson<{
      data?: Array<{ id?: number; name?: string; picture_big?: string; nb_fan?: number }>;
    }>(`https://api.deezer.com/search/artist?q=${encodeURIComponent(queryName)}&limit=20`, 4000);
    const candidates = (json?.data ?? []).filter((c) => c.id && c.id !== excludeId);
    if (candidates.length === 0) return null;
    const targetNorm = normalizeMatchKey(queryName);
    const exactMatches = candidates.filter((c) => normalizeMatchKey(c.name || '') === targetNorm);
    if (exactMatches.length > 0) return exactMatches.sort((a, b) => (b.nb_fan || 0) - (a.nb_fan || 0))[0];
    const fuzzyMatches = candidates.filter((c) => c.name && artistNamesMatch(c.name, queryName));
    if (fuzzyMatches.length > 0) return fuzzyMatches.sort((a, b) => (b.nb_fan || 0) - (a.nb_fan || 0))[0];
    return null;
  }

  if (rawId.startsWith('sp_ar_')) {
    const spCatalog = await fetchSpotifyEmbedArtist(rawId.replace(/^sp_ar_/, ''));
    if (spCatalog) {
      const bioInfo = await getArtistBioInfoNative(spCatalog.artist.name, ['Spotify']);
      const payload = {
        artist: { ...spCatalog.artist, ...bioInfo },
        tracks: spCatalog.tracks,
        albums: spCatalog.albums,
      };
      artistCatalogCache.set(artistCacheKey, { ts: Date.now(), data: payload });
      return payload;
    }
  }
  if (rawId.startsWith('yt_ar_')) {
    const ytCatalog = await buildYouTubeMusicArtistCatalog(rawId);
    if (ytCatalog) {
      artistCatalogCache.set(artistCacheKey, { ts: Date.now(), data: ytCatalog });
      return ytCatalog;
    }
  }
  if (rawId.startsWith('it_ar_')) {
    const itCatalog = await buildItunesArtistCatalog(rawName || 'Artista', rawId.replace(/^it_ar_/, ''));
    if (itCatalog) {
      artistCatalogCache.set(artistCacheKey, { ts: Date.now(), data: itCatalog });
      return itCatalog;
    }
  }

  type DzArtist = { id?: number; name?: string; picture_big?: string; nb_fan?: number };
  let artist: DzArtist | null = null;
  if (/^\d+$/.test(rawId)) {
    const dj = await fetchDeezerJson<DzArtist>(`https://api.deezer.com/artist/${rawId}`, 3500);
    if (dj?.id) artist = dj;
  }
  if (!artist?.id && rawName) {
    artist = await findDeezerArtist(rawName);
    if (!artist?.id) {
      const aliasLabel = await resolveWikidataArtistAlias(rawName);
      if (aliasLabel) artist = await findDeezerArtist(aliasLabel);
    }
    if (!artist?.id && primaryName.toLowerCase() !== rawName.toLowerCase()) {
      artist = await findDeezerArtist(primaryName);
    }
  }

  const hydrateDeezerArtist = async (dzArtist: DzArtist) => {
    const resolvedArtistName = dzArtist.name || rawName || 'Artista';
    const [topJson, page1Json, page2Json, itunesArtistRows, mbTypesMap] = await Promise.all([
      fetchDeezerJson<{ data?: DeezerTrackPayload[] }>(
        `https://api.deezer.com/artist/${dzArtist.id}/top?limit=25`,
      ),
      fetchDeezerJson<{
        data?: Array<{
          id?: number;
          title?: string;
          cover_big?: string;
          cover_medium?: string;
          release_date?: string;
          record_type?: string;
          nb_tracks?: number;
        }>;
      }>(`https://api.deezer.com/artist/${dzArtist.id}/albums?limit=100&index=0`),
      fetchDeezerJson<{
        data?: Array<{
          id?: number;
          title?: string;
          cover_big?: string;
          cover_medium?: string;
          release_date?: string;
          record_type?: string;
          nb_tracks?: number;
        }>;
      }>(`https://api.deezer.com/artist/${dzArtist.id}/albums?limit=100&index=100`),
      getItunesArtistAlbums(resolvedArtistName),
      getArtistMbSecondaryTypes(resolvedArtistName),
    ]);

    const itIndex = indexItunesRowsByAlbum(itunesArtistRows);
    const tracks: Track[] = [];
    const albumsMap = new Map<string, SearchAlbumResult>();
    const genreCounts = new Map<string, number>();

    for (const item of topJson?.data ?? []) {
      const norm = normalizeDeezerTrack(item);
      if (norm) tracks.push(norm);
    }

    for (const alJson of [page1Json, page2Json]) {
      for (const al of alJson?.data ?? []) {
        if (!al.id || !al.title) continue;
        const idStr = String(al.id);
        if (albumsMap.has(idStr)) continue;
        const exactIt = itIndex.exact.get(normalizeMatchKey(al.title)) ?? [];
        const baseIt = itIndex.base.get(normalizeMatchKey(stripEditionTags(al.title))) ?? [];
        const matchedIt = Array.from(new Set([...exactIt, ...baseIt]));
        for (const itR of matchedIt) {
          if (itR.primaryGenreName && itR.primaryGenreName !== 'Music') {
            genreCounts.set(itR.primaryGenreName, (genreCounts.get(itR.primaryGenreName) || 0) + 1);
          }
        }
        const mbSec =
          mbTypesMap.get(normalizeMatchKey(al.title)) ??
          mbTypesMap.get(normalizeMatchKey(stripEditionTags(al.title))) ??
          [];
        const rType = classifyReleaseType({
          title: al.title,
          artistName: resolvedArtistName,
          dzRecordType: al.record_type,
          dzTrackCount: al.nb_tracks,
          itRows: matchedIt,
          mbSecondaryTypes: mbSec,
        });
        const verified = pickVerifiedAlbumInfo({
          title: al.title,
          recordType: rType,
          dzReleaseDate: al.release_date,
          itRows: matchedIt,
        });
        albumsMap.set(idStr, {
          id: idStr,
          name: al.title,
          artist: resolvedArtistName,
          coverUrl: al.cover_big || al.cover_medium || dzArtist.picture_big || '',
          year: verified.year,
          reissueYear: verified.reissueYear,
          recordType: rType,
          releaseDate: verified.releaseDate,
        });
      }
    }

    if (albumsMap.size === 0 && itunesArtistRows.length > 0) {
      for (const r of itunesArtistRows) {
        if (!r.collectionId || !r.collectionName) continue;
        const idStr = `it_al_${r.collectionId}`;
        if (albumsMap.has(idStr)) continue;
        const mbSec =
          mbTypesMap.get(normalizeMatchKey(r.collectionName)) ??
          mbTypesMap.get(normalizeMatchKey(stripEditionTags(r.collectionName))) ??
          [];
        const rType = classifyReleaseType({
          title: r.collectionName,
          artistName: resolvedArtistName,
          dzTrackCount: r.trackCount,
          itRows: [r],
          mbSecondaryTypes: mbSec,
        });
        const verified = pickVerifiedAlbumInfo({
          title: r.collectionName,
          recordType: rType,
          itRows: [r],
        });
        albumsMap.set(idStr, {
          id: idStr,
          name: r.collectionName,
          artist: resolvedArtistName,
          coverUrl: r.artworkUrl100 ? r.artworkUrl100.replace('100x100bb', '500x500bb') : '',
          year: verified.year,
          reissueYear: verified.reissueYear,
          recordType: rType,
          releaseDate: verified.releaseDate,
        });
      }
    }

    const topGenres = Array.from(genreCounts.entries())
      .sort((a, b) => b[1] - a[1])
      .map(([g]) => g)
      .slice(0, 3);
    return { dzArtist, resolvedArtistName, tracks, albumsMap, topGenres };
  };

  if (artist?.id) {
    let hydrated = await hydrateDeezerArtist(artist);
    if (hydrated.tracks.length === 0 && hydrated.albumsMap.size === 0 && rawName) {
      const altArtist = await findDeezerArtist(rawName, artist.id);
      if (altArtist?.id) {
        const altHydrated = await hydrateDeezerArtist(altArtist);
        if (altHydrated.tracks.length > 0 || altHydrated.albumsMap.size > 0) {
          hydrated = altHydrated;
        }
      }
    }

    if (hydrated.tracks.length > 0 || hydrated.albumsMap.size > 0) {
      const albums = Array.from(hydrated.albumsMap.values()).sort((a, b) => {
        const da = a.releaseDate || (a.year ? `${a.year}-01-01` : '0000-00-00');
        const db = b.releaseDate || (b.year ? `${b.year}-01-01` : '0000-00-00');
        return db.localeCompare(da);
      });
      const bioInfo = await getArtistBioInfoNative(hydrated.resolvedArtistName, hydrated.topGenres);
      const payload = {
        artist: {
          id: String(hydrated.dzArtist.id),
          name: hydrated.resolvedArtistName,
          coverUrl: hydrated.dzArtist.picture_big || albums[0]?.coverUrl || '',
          monthlyListeners: hydrated.dzArtist.nb_fan || 850000,
          bio: bioInfo.bio,
          description: bioInfo.description,
          genres: bioInfo.genres,
          wikiUrl: bioInfo.wikiUrl,
        },
        tracks: hydrated.tracks,
        albums,
      };
      artistCatalogCache.set(artistCacheKey, { ts: Date.now(), data: payload });
      return payload;
    }
  }

  const itCatalog = await buildItunesArtistCatalog(rawName || primaryName);
  if (itCatalog) {
    artistCatalogCache.set(artistCacheKey, { ts: Date.now(), data: itCatalog });
    return itCatalog;
  }

  if (rawName) {
    const wd = await getWikidataEntityForArtist(rawName);
    const spId = wd.spotifyArtistId || (await findSpotifyArtistIdViaMusicBrainz(rawName));
    if (spId) {
      const spCatalog = await fetchSpotifyEmbedArtist(spId);
      if (spCatalog) {
        const bioInfo = await getArtistBioInfoNative(spCatalog.artist.name, ['Spotify']);
        const payload = {
          artist: { ...spCatalog.artist, ...bioInfo },
          tracks: spCatalog.tracks,
          albums: spCatalog.albums,
        };
        artistCatalogCache.set(artistCacheKey, { ts: Date.now(), data: payload });
        return payload;
      }
    }
    const ytMatches = await searchYouTubeMusicArtists(rawName);
    const bestYt = ytMatches.find((a) => artistNamesMatch(a.name, rawName)) ?? ytMatches[0];
    if (bestYt) {
      const ytCatalog = await buildYouTubeMusicArtistCatalog(bestYt.id);
      if (ytCatalog) {
        artistCatalogCache.set(artistCacheKey, { ts: Date.now(), data: ytCatalog });
        return ytCatalog;
      }
    }
  }

  return { artist: null, tracks: [], albums: [] };
}

export async function fetchAlbumCatalogNative(id: string, name: string, artist: string) {
  if (id.startsWith('yt_al_')) {
    const ytAlbum = await buildYouTubeMusicAlbum(id);
    if (ytAlbum && ytAlbum.tracks.length > 0) {
      return { album: ytAlbum.album, tracks: ytAlbum.tracks };
    }
  }
  if (id.startsWith('sp_al_')) {
    const spAlbum = await fetchSpotifyEmbedAlbum(id.replace(/^sp_al_/, ''));
    if (spAlbum && spAlbum.tracks.length > 0) {
      return { album: spAlbum.album, tracks: spAlbum.tracks };
    }
  }

  const itExplicitId = /^it_al_(\d+)$/.exec(id)?.[1];
  let albumId = /^\d+$/.test(id) ? id : '';
  if (!albumId && !itExplicitId && name) {
    const cleanArtist = artist.split(/,|\bfeat\.?\b|\bft\.?\b/i)[0].trim();
    const q = cleanArtist ? `${name} ${cleanArtist}` : name;
    const sj = await fetchDeezerJson<{
      data?: Array<{ id?: number; title?: string; nb_tracks?: number; artist?: { name?: string } }>;
    }>(`https://api.deezer.com/search/album?q=${encodeURIComponent(q)}&limit=10`);
    const candidates = sj?.data ?? [];
    const artistFiltered = cleanArtist
      ? candidates.filter((c) => c.artist?.name && artistNamesMatch(c.artist.name, cleanArtist))
      : candidates;
    const pool = artistFiltered.length > 0 ? artistFiltered : candidates;
    const targetKey = normalizeMatchKey(name);
    const exact = pool.find((c) => normalizeMatchKey(c.title || '') === targetKey && (c.nb_tracks || 0) > 1);
    const multiTrack = pool.find((c) => (c.nb_tracks || 0) > 1);
    const picked = exact ?? multiTrack ?? pool[0];
    if (picked?.id) albumId = String(picked.id);
  }

  let albumMeta: (SearchAlbumResult & {
    label?: string;
    genres?: string[];
    copyright?: string;
  }) | null = null;
  const tracks: Track[] = [];
  const seenIds = new Set<string>();

  type DeezerAlbumMeta = {
    id?: number;
    title?: string;
    cover_big?: string;
    cover_medium?: string;
    release_date?: string;
    record_type?: string;
    nb_tracks?: number;
    label?: string;
    genres?: { data?: Array<{ name?: string }> };
    artist?: { name?: string };
    tracks?: { data?: DeezerTrackPayload[] };
  };
  let al: DeezerAlbumMeta | null = null;

  if (albumId) {
    const [metaJson, tracksP1Json, tracksP2Json] = await Promise.all([
      fetchDeezerJson<DeezerAlbumMeta>(`https://api.deezer.com/album/${albumId}`),
      fetchDeezerJson<{ data?: DeezerTrackPayload[] }>(
        `https://api.deezer.com/album/${albumId}/tracks?limit=100&index=0`,
      ),
      fetchDeezerJson<{ data?: DeezerTrackPayload[] }>(
        `https://api.deezer.com/album/${albumId}/tracks?limit=100&index=100`,
      ),
    ]);
    al = metaJson;
    const resolvedTitle = al?.title || name;
    const resolvedArtist = al?.artist?.name || artist || 'Artista';
    const resolvedCover = al?.cover_big || al?.cover_medium || '';

    const [itSearchRows, itArtistRows] = await Promise.all([
      resolvedTitle ? searchItunesAlbumCandidates(resolvedTitle, resolvedArtist) : Promise.resolve([]),
      resolvedArtist && resolvedArtist !== 'Artista'
        ? getItunesArtistAlbums(resolvedArtist)
        : Promise.resolve([]),
    ]);
    const combinedItRows = [...itSearchRows, ...itArtistRows];
    const rType = classifyReleaseType({
      title: resolvedTitle,
      artistName: resolvedArtist,
      dzRecordType: al?.record_type,
      dzTrackCount: al?.nb_tracks,
      itRows: combinedItRows,
    });
    const dzYear = parseValidYear(al?.release_date);
    const preliminary = pickVerifiedAlbumInfo({
      title: resolvedTitle,
      recordType: rType,
      dzReleaseDate: al?.release_date,
      dzLabel: al?.label,
      dzGenres: (al?.genres?.data ?? []).map((g) => g.name || '').filter(Boolean),
      itRows: combinedItRows,
    });

    let mbYear: number | null = null;
    if (
      resolvedTitle &&
      (!preliminary.year || (dzYear && preliminary.year && Math.abs(dzYear - preliminary.year) > 1))
    ) {
      mbYear = await queryMusicBrainzFirstYear(resolvedTitle, resolvedArtist);
    }

    const verified = mbYear
      ? pickVerifiedAlbumInfo({
          title: resolvedTitle,
          recordType: rType,
          dzReleaseDate: al?.release_date,
          dzLabel: al?.label,
          dzGenres: (al?.genres?.data ?? []).map((g) => g.name || '').filter(Boolean),
          itRows: combinedItRows,
          mbYear,
        })
      : preliminary;

    if (al?.title) {
      albumMeta = {
        id: String(al.id || albumId),
        name: al.title,
        artist: resolvedArtist,
        coverUrl: resolvedCover,
        year: verified.year,
        reissueYear: verified.reissueYear,
        releaseDate: verified.releaseDate,
        recordType: rType,
        label: verified.label,
        genres: verified.genres,
        copyright: verified.copyright,
      };
    }

    const fallbackInfo = {
      id: albumMeta?.id || albumId,
      title: albumMeta?.name || name,
      coverUrl: albumMeta?.coverUrl || '',
    };

    for (const trJson of [tracksP1Json, tracksP2Json]) {
      for (const t of trJson?.data ?? []) {
        const norm = normalizeDeezerTrack(t, fallbackInfo);
        if (norm) {
          if (verified.year) norm.year = verified.year;
          if (verified.genres?.[0]) norm.genre = verified.genres[0];
          if (!seenIds.has(norm.id)) {
            seenIds.add(norm.id);
            tracks.push(norm);
          }
        }
      }
    }

    if (tracks.length === 0 && al?.tracks?.data?.length) {
      for (const t of al.tracks.data) {
        const norm = normalizeDeezerTrack(t, fallbackInfo);
        if (norm) {
          if (verified.year) norm.year = verified.year;
          if (verified.genres?.[0]) norm.genre = verified.genres[0];
          if (!seenIds.has(norm.id)) {
            seenIds.add(norm.id);
            tracks.push(norm);
          }
        }
      }
    }
  }

  if ((itExplicitId || tracks.length === 0) && (itExplicitId || name || albumMeta?.name)) {
    const targetName = albumMeta?.name || name;
    const targetArtist = albumMeta?.artist || artist;
    let collectionId = itExplicitId;
    let candidates: ItunesAlbumRow[] = [];
    let chosen: ItunesAlbumRow | undefined;

    if (!collectionId) {
      candidates = await searchItunesAlbumCandidates(targetName, targetArtist);
      const targetKey = normalizeMatchKey(targetName);
      chosen =
        candidates.find(
          (c) => normalizeMatchKey(c.collectionName || '') === targetKey && (c.trackCount || 0) > 1,
        ) ??
        candidates.find((c) => (c.trackCount || 0) > 1) ??
        candidates[0];
      if (chosen?.collectionId) collectionId = String(chosen.collectionId);
    }

    if (collectionId) {
      const lookupJson = await fetchItunesJson<{
        results?: Array<
          ItunesAlbumRow & {
            wrapperType?: string;
            trackId?: number;
            trackName?: string;
            artistName?: string;
            collectionName?: string;
            trackTimeMillis?: number;
            artworkUrl100?: string;
            previewUrl?: string;
            primaryGenreName?: string;
            trackExplicitness?: string;
          }
        >;
      }>(`https://itunes.apple.com/lookup?id=${collectionId}&entity=song&limit=200`);
      if (lookupJson) {
        const colRow = (lookupJson.results ?? []).find((r) => r.wrapperType === 'collection') ?? chosen;
        const rowsForVerify = colRow ? [colRow, ...candidates] : candidates;
        const resolvedColName = colRow?.collectionName || targetName;
        const resolvedColArtist = colRow?.artistName || targetArtist || 'Artista';
        const cover = colRow?.artworkUrl100
          ? colRow.artworkUrl100.replace('100x100bb', '500x500bb')
          : albumMeta?.coverUrl || '';
        const verified = pickVerifiedAlbumInfo({
          title: resolvedColName,
          dzReleaseDate: al?.release_date,
          dzLabel: al?.label,
          itRows: rowsForVerify,
        });
        const fallbackType = classifyReleaseType({
          title: resolvedColName,
          artistName: resolvedColArtist,
          dzRecordType: al?.record_type,
          dzTrackCount: colRow?.trackCount,
          itRows: rowsForVerify,
        });
        if (!albumMeta) {
          albumMeta = {
            id: `it_al_${collectionId}`,
            name: resolvedColName,
            artist: resolvedColArtist,
            coverUrl: cover,
            year: verified.year,
            reissueYear: verified.reissueYear,
            releaseDate: verified.releaseDate,
            recordType: fallbackType,
            label: verified.label,
            genres: verified.genres,
            copyright: verified.copyright || colRow?.copyright,
          };
        }
        for (const item of lookupJson.results ?? []) {
          if (item.wrapperType !== 'track' || !item.trackId || !item.trackName) continue;
          const trArtist = item.artistName || albumMeta.artist;
          const { bpm, keyIndex } = deterministicAudioSeed(`${item.trackName}:${trArtist}`);
          const track: Track = {
            id: `it_tr_${item.trackId}`,
            title: item.trackName.slice(0, 200),
            artist: trArtist.slice(0, 200),
            album: (item.collectionName || albumMeta.name).slice(0, 200),
            albumId: albumMeta.id,
            durationMs: Math.min(3600000, Math.max(1000, item.trackTimeMillis || 195000)),
            coverUrl: cover,
            genre: item.primaryGenreName || 'Catálogo',
            source: 'spotify',
            bpm,
            keyIndex,
            year: verified.year,
          };
          if (item.previewUrl) track.previewUrl = item.previewUrl;
          if (item.trackExplicitness === 'explicit') track.explicit = true;
          tracks.push(track);
        }
      }
    }
  }

  if (
    albumMeta &&
    albumMeta.recordType !== 'single' &&
    albumMeta.recordType !== 'ep' &&
    hasLiveTrackTitles(tracks.map((t) => t.title))
  ) {
    albumMeta.recordType = 'live';
  }

  return { album: albumMeta, tracks };
}

export async function fetchPlaylistCatalogNative(rawId: string) {
  const cleanId = rawId.replace(/^dz_pl_/, '');
  if (!/^\d{1,20}$/.test(cleanId)) return null;

  const [pl, tracksPage] = await Promise.all([
    fetchDeezerJson<{
      id?: number;
      title?: string;
      description?: string;
      picture_big?: string;
      creator?: { name?: string };
      tracks?: { data?: DeezerTrackPayload[] };
    }>(`https://api.deezer.com/playlist/${cleanId}`, 4000),
    fetchDeezerJson<{ data?: DeezerTrackPayload[] }>(
      `https://api.deezer.com/playlist/${cleanId}/tracks?limit=100`,
      4000,
    ),
  ]);

  if (!pl) return null;
  const rawTracks =
    (tracksPage?.data?.length ?? 0) >= (pl.tracks?.data?.length ?? 0)
      ? tracksPage?.data ?? []
      : pl.tracks?.data ?? [];

  const tracks: Track[] = [];
  for (const t of rawTracks) {
    const norm = normalizeDeezerTrack(t, { title: pl.title, coverUrl: pl.picture_big });
    if (norm) tracks.push(norm);
  }

  return {
    id: `dz_pl_${cleanId}`,
    name: pl.title || 'Playlist',
    description: pl.description || 'Playlist pública',
    coverUrl: pl.picture_big || tracks[0]?.coverUrl || '',
    spotifyOwner: pl.creator?.name || 'Comunidad',
    source: 'spotify' as const,
    tracks,
  };
}

function parseRssDurationMs(raw?: string): number {
  if (!raw) return 1800000;
  const clean = raw.trim();
  if (/^\d+$/.test(clean)) return Math.max(30000, Number(clean) * 1000);
  const parts = clean.split(':').map((n) => Number(n));
  if (parts.some((n) => Number.isNaN(n))) return 1800000;
  if (parts.length === 2) return (parts[0] * 60 + parts[1]) * 1000;
  if (parts.length === 3) return (parts[0] * 3600 + parts[1] * 60 + parts[2]) * 1000;
  return 1800000;
}

export async function fetchPodcastDetailNative(rawPodcastId: string): Promise<{
  podcast: PodcastShow | null;
  episodes: PodcastEpisode[];
}> {
  const pid = rawPodcastId.replace(/^pod_/, '').trim();
  if (!/^\d{3,20}$/.test(pid)) return { podcast: null, episodes: [] };

  const cached = podcastDetailCache.get(pid);
  if (cached && Date.now() - cached.ts < 15 * 60 * 1000) {
    return { podcast: cached.podcast, episodes: cached.episodes };
  }

  const lookup = await fetchItunesJson<{
    results?: Array<{
      kind?: string;
      wrapperType?: string;
      collectionId?: number;
      trackId?: number;
      collectionName?: string;
      trackName?: string;
      artistName?: string;
      artworkUrl600?: string;
      artworkUrl160?: string;
      artworkUrl100?: string;
      primaryGenreName?: string;
      feedUrl?: string;
      episodeUrl?: string;
      description?: string;
      shortDescription?: string;
      trackTimeMillis?: number;
      releaseDate?: string;
      trackCount?: number;
    }>;
  }>(`https://itunes.apple.com/lookup?id=${encodeURIComponent(pid)}&entity=podcastEpisode&country=ES&limit=50`, 4500);

  const rows = lookup?.results ?? [];
  const showRow = rows.find((r) => r.kind === 'podcast' || r.wrapperType === 'collection') ?? rows[0];
  if (!showRow) return { podcast: null, episodes: [] };

  const podcast: PodcastShow = {
    id: pid,
    title: showRow.collectionName || showRow.trackName || 'Podcast',
    author: showRow.artistName || 'Creador',
    coverUrl:
      showRow.artworkUrl600 ||
      (showRow.artworkUrl100 || '').replace('100x100bb', '600x600bb'),
    genre: showRow.primaryGenreName || 'Podcast',
    episodeCount: showRow.trackCount,
  };

  const episodes: PodcastEpisode[] = [];
  for (const r of rows) {
    if (r.kind !== 'podcast-episode' || !r.episodeUrl || !r.trackName) continue;
    episodes.push({
      id: `pod_ep_${r.trackId || sanitizeSafeId(r.trackName, 'ep')}`,
      podcastId: pid,
      podcastTitle: podcast.title,
      author: podcast.author,
      title: r.trackName,
      description: (r.shortDescription || r.description || '')
        .replace(/<[^>]+>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim(),
      audioUrl: r.episodeUrl,
      coverUrl: r.artworkUrl600 || r.artworkUrl160 || podcast.coverUrl,
      durationMs: Math.max(30000, r.trackTimeMillis || 1800000),
      releaseDate: (r.releaseDate || '').slice(0, 10),
      genre: podcast.genre,
    });
  }

  if (episodes.length === 0 && showRow.feedUrl && /^https?:\/\//i.test(showRow.feedUrl)) {
    const rssRes = await httpRequestText(showRow.feedUrl, {
      headers: { 'User-Agent': 'SonoraPodcastPlayer/1.0' },
      timeoutMs: 4500,
    });
    if (rssRes.ok && rssRes.text) {
      let idx = 0;
      for (const itemMatch of rssRes.text.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
        const block = itemMatch[1];
        const encUrl =
          block.match(/<enclosure[^>]*url="([^"]+)"/i)?.[1] ||
          block.match(/<media:content[^>]*url="([^"]+)"/i)?.[1];
        const rawTitle = block.match(/<title>([\s\S]*?)<\/title>/i)?.[1];
        if (!encUrl || !rawTitle || !/^https?:\/\//i.test(encUrl)) continue;
        const rawDesc = block.match(/<description>([\s\S]*?)<\/description>/i)?.[1] || '';
        const rawDur = block.match(/<itunes:duration>([^<]+)<\/itunes:duration>/i)?.[1];
        const rawPub = block.match(/<pubDate>([^<]+)<\/pubDate>/i)?.[1];
        const parsedDate = rawPub ? new Date(rawPub) : null;
        const releaseDate =
          parsedDate && !Number.isNaN(parsedDate.getTime())
            ? parsedDate.toISOString().slice(0, 10)
            : '';
        episodes.push({
          id: `pod_ep_${pid}_${idx}`,
          podcastId: pid,
          podcastTitle: podcast.title,
          author: podcast.author,
          title: decodeXmlEntities(rawTitle),
          description: decodeXmlEntities(rawDesc)
            .replace(/<[^>]+>/g, ' ')
            .replace(/\s+/g, ' ')
            .trim(),
          audioUrl: decodeXmlEntities(encUrl),
          coverUrl: podcast.coverUrl,
          durationMs: parseRssDurationMs(rawDur),
          releaseDate,
          genre: podcast.genre,
        });
        idx += 1;
        if (episodes.length >= 40) break;
      }
    }
  }

  if (episodes.length > 0) {
    podcastDetailCache.set(pid, { ts: Date.now(), podcast, episodes });
  }
  return { podcast, episodes };
}

export async function importSpotifyNative(
  rawInput: string,
): Promise<{
  playlists?: ImportedPlaylistPayload[];
  followedArtists?: string[];
  warning?: string;
  error?: string;
}> {
  const input = rawInput.trim();
  if (!input || input.length > 8000) {
    return { error: 'Pega un enlace de perfil, playlist o artista público de Spotify.' };
  }

  const expandedInput = await resolveShortSpotifyUrl(input);
  const playlistIds = new Set<string>();
  for (const match of expandedInput.matchAll(
    /open\.spotify\.com\/(?:intl-[a-z]{2}\/)?playlist\/([a-zA-Z0-9]{10,40})|spotify:playlist:([a-zA-Z0-9]{10,40})/g,
  )) {
    const id = match[1] || match[2];
    if (id) playlistIds.add(id);
  }

  const artistIds = new Set<string>();
  for (const match of expandedInput.matchAll(
    /open\.spotify\.com\/(?:intl-[a-z]{2}\/)?artist\/([a-zA-Z0-9]{10,40})|spotify:artist:([a-zA-Z0-9]{10,40})/g,
  )) {
    const id = match[1] || match[2];
    if (id) artistIds.add(id);
  }

  let username: string | null = null;
  const userUrlMatch = expandedInput.match(
    /open\.spotify\.com\/(?:intl-[a-z]{2}\/)?user\/([a-zA-Z0-9._-]{1,120})/,
  );
  const userUriMatch = expandedInput.match(/spotify:user:([a-zA-Z0-9._-]{1,120})/);
  if (userUrlMatch?.[1]) username = userUrlMatch[1];
  else if (userUriMatch?.[1]) username = userUriMatch[1];
  else if (
    playlistIds.size === 0 &&
    artistIds.size === 0 &&
    /^[a-zA-Z0-9._-]{1,120}$/.test(input)
  ) {
    username = input;
  }

  if (username) {
    const discovered = await fetchPublicProfilePlaylists(username);
    for (const id of discovered) playlistIds.add(id);
  }

  if (playlistIds.size === 0 && artistIds.size === 0) {
    return {
      error: username
        ? `No se encontraron listas públicas visibles en el perfil "${username}". Comprueba que tu perfil y tus listas sean públicos, o pega el enlace directo de cada lista.`
        : 'No se detectó un enlace válido de perfil, playlist o artista de Spotify.',
    };
  }

  const importedPlaylists: ImportedPlaylistPayload[] = [];
  const plIdList = Array.from(playlistIds).slice(0, 100);
  for (let i = 0; i < plIdList.length; i += 4) {
    const batch = await Promise.all(plIdList.slice(i, i + 4).map((id) => fetchFullSpotifyPlaylist(id)));
    for (const pl of batch) {
      if (pl) importedPlaylists.push(pl);
    }
  }

  const followedArtists: string[] = [];
  const seenArtists = new Set<string>();
  const artistIdList = Array.from(artistIds).slice(0, 150);
  for (let i = 0; i < artistIdList.length; i += 8) {
    const batch = await Promise.all(
      artistIdList.slice(i, i + 8).map((aid) => fetchSpotifyEmbedArtist(aid)),
    );
    for (const artistData of batch) {
      const name = artistData?.artist?.name?.trim();
      if (name && !seenArtists.has(name.toLowerCase())) {
        seenArtists.add(name.toLowerCase());
        followedArtists.push(name);
      }
    }
  }

  if (importedPlaylists.length === 0 && followedArtists.length === 0) {
    return {
      error: 'No se pudo leer ese contenido de Spotify. Comprueba que sea público.',
    };
  }

  const warning = username
    ? 'Spotify restringe el acceso público a tu lista privada de «Siguiendo» sin autorización oficial. Se importaron únicamente tus listas públicas (sin añadir artistas de las listas ni escuchados). Para importar exactamente a los artistas que sigues, pega sus enlaces de artista o sube Follow.json / YourLibrary.json.'
    : undefined;

  return {
    playlists: importedPlaylists,
    followedArtists,
    warning,
  };
}
