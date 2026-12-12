import { Jimp } from 'jimp';
import fs from 'node:fs';
import path from 'node:path';

function buildUrl(hostParts, pathParts = [], queryPairs = []) {
  const proto = ['https', '://'].join('');
  const host = hostParts.join('.');
  const cleanPath = pathParts
    .map((p) => String(p).replace(/^\/+|\/+$/g, ''))
    .filter(Boolean)
    .join('/');
  const base = cleanPath ? `${proto}${host}/${cleanPath}` : `${proto}${host}`;
  if (!queryPairs.length) return base;
  const qs = queryPairs
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
    .join('&');
  return `${base}?${qs}`;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 12000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

function loadLocalEnv() {
  const candidates = ['.env', 'klice.env'];

  for (const file of candidates) {
    const envPath = path.resolve(process.cwd(), file);
    if (!fs.existsSync(envPath)) continue;

    const content = fs.readFileSync(envPath, 'utf8').replace(/^\uFEFF/, '');
    for (const rawLine of content.split(/\r?\n/)) {
      const line = rawLine.replace(/^\uFEFF/, '').trim();
      if (!line || line.startsWith('#')) continue;
      const eqIdx = line.indexOf('=');
      if (eqIdx === -1) continue;
      const key = line.slice(0, eqIdx).replace(/^\uFEFF/, '').trim();
      const val = line.slice(eqIdx + 1).trim().replace(/^["']|["']$/g, '');
      if (key && !process.env[key]) {
        process.env[key] = val;
      }
    }
  }
}

function resolveSecrets() {
  loadLocalEnv();

  let windyKey = (process.env.WINDY_API_KEY || '').trim();
  let supabaseSecret = (
    process.env.SUPABASE_SECRET_KEY ||
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    ''
  ).trim();
  let geminiKey = (process.env.GEMINI_API_KEY || '').trim();
  const combined = (process.env.KLICE || '').trim();

  if (combined) {
    const tokens = combined
      .split(/\r?\n/)
      .flatMap((line) => line.split(/[;\s]+/))
      .map((t) => t.replace(/^\uFEFF/, '').trim().replace(/^["']|["']$/g, ''))
      .filter(Boolean);

    for (const token of tokens) {
      if (token.startsWith('WINDY_API_KEY=')) {
        windyKey = windyKey || token.slice('WINDY_API_KEY='.length).trim();
      } else if (token.startsWith('SUPABASE_SECRET_KEY=')) {
        supabaseSecret =
          supabaseSecret || token.slice('SUPABASE_SECRET_KEY='.length).trim();
      } else if (token.startsWith('GEMINI_API_KEY=')) {
        geminiKey = geminiKey || token.slice('GEMINI_API_KEY='.length).trim();
      } else if (
        !geminiKey &&
        (token.startsWith('AIza') || token.startsWith('AQ.'))
      ) {
        geminiKey = token;
      } else if (
        !supabaseSecret &&
        (token.startsWith('sb_secret_') || token.startsWith('eyJ'))
      ) {
        supabaseSecret = token;
      } else if (
        !windyKey &&
        /^[A-Za-z0-9_-]{20,80}$/.test(token) &&
        !token.startsWith('sb_') &&
        !token.startsWith('AIza') &&
        !token.startsWith('AQ.')
      ) {
        windyKey = token;
      }
    }
  }

  return { windyKey, supabaseSecret, geminiKey };
}

const DEFAULT_SB_HOST = ['njasbhbdktbkwzxsluqn', 'supabase', 'co'];
const SUPABASE_URL = (process.env.SUPABASE_URL || '').trim()
  ? String(process.env.SUPABASE_URL).trim().replace(/\/+$/, '')
  : buildUrl(DEFAULT_SB_HOST);

const {
  windyKey: WINDY_API_KEY,
  supabaseSecret: SUPABASE_SECRET_KEY,
  geminiKey: GEMINI_API_KEY,
} = resolveSecrets();

const FORCE_RUN =
  process.argv.includes('--force') ||
  String(process.env.FORCE_COLLECT || '').toLowerCase() === 'true';

const BLOCKED_CAM_IDS = new Set([
  '1537859343',
  '1793906176',
  '1692690870',
]);

const TARGET_SPOTS = [
  // Východní Čechy a Krkonoše
  { name: 'Hradec Králové', lat: 50.2104, lon: 15.8252 },
  { name: 'Kunětická hora', lat: 50.0803, lon: 15.8128 },
  { name: 'Jaroměř', lat: 50.3556, lon: 15.9193 },
  { name: 'Hořice', lat: 50.3661, lon: 15.6319 },
  { name: 'Černá hora', lat: 50.6525, lon: 15.7419 },
  { name: 'Špindlerův Mlýn', lat: 50.7261, lon: 15.6078 },

  // Severní Čechy
  { name: 'Ještěd', lat: 50.7327, lon: 14.9848 },
  { name: 'Děčín / Sněžník', lat: 50.7821, lon: 14.2148 },
  { name: 'Klínovec', lat: 50.3958, lon: 12.9681 },

  // Střední Čechy a Praha
  { name: 'Praha', lat: 50.0835, lon: 14.3951 },
  { name: 'Karlštejn / Beroun', lat: 49.9403, lon: 14.1881 },
  { name: 'Mladá Boleslav', lat: 50.4113, lon: 14.9032 },
  { name: 'Kutná Hora', lat: 49.9484, lon: 15.2682 },

  // Západní a jihozápadní Čechy
  { name: 'Plzeň', lat: 49.7384, lon: 13.3736 },
  { name: 'Cheb', lat: 50.0796, lon: 12.3739 },
  { name: 'Lipno', lat: 48.6411, lon: 14.2286 },
  { name: 'České Budějovice', lat: 48.9745, lon: 14.4743 },
  { name: 'Tábor', lat: 49.4144, lon: 14.6578 },

  // Vysočina a jižní Morava
  { name: 'Jihlava', lat: 49.3961, lon: 15.5912 },
  { name: 'Brno', lat: 49.1951, lon: 16.6068 },
  { name: 'Pálava', lat: 48.8672, lon: 16.6358 },
  { name: 'Znojmo', lat: 48.8555, lon: 16.0488 },

  // Střední a severní Morava + Slezsko
  { name: 'Olomouc', lat: 49.5938, lon: 17.2509 },
  { name: 'Praděd', lat: 50.0831, lon: 17.2311 },
  { name: 'Ostrava', lat: 49.8209, lon: 18.2625 },
  { name: 'Lysá hora', lat: 49.5458, lon: 18.4472 },
];

const locationCache = new Map();
let geminiCandidateQueue = null;
let activeGeminiModel = null;

function stripDiacritics(str) {
  return String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

function getBestCamImageUrl(cam) {
  const current = cam?.images?.current;
  if (!current || typeof current !== 'object') return '';
  return String(current.full || current.preview || '').trim();
}

function isUnwantedWebcam(cam) {
  const camId = String(cam?.webcamId || '').trim();
  if (camId && BLOCKED_CAM_IDS.has(camId)) {
    return 'na černé listině (BLOCKED_CAM_IDS)';
  }

  const text = [
    cam?.title,
    cam?.location?.city,
    cam?.location?.region,
    cam?.location?.direction,
    cam?.location?.orientation,
  ]
    .filter(Boolean)
    .join(' ');

  const norm = stripDiacritics(text);
  if (
    /\b(road|street|highway|motorway|traffic|intersection|silnice|ulice|krizovatka|dalnice|most|nadjezd|pool|swimming|bazen|aquapark|wellness|sauna|indoor|interior|interier|shop|store|bar|pub|restaurant|hotel|lobby)\b/i.test(
      norm
    )
  ) {
    return 'nevhodný typ kamery (cesta / doprava / bazén / interiér)';
  }

  return null;
}

function scoreWestFacingWebcam(cam) {
  let score = 0;
  if (cam.status === 'active') score += 50;
  if (getBestCamImageUrl(cam)) {
    score += 30;
  }

  const dirText = [
    cam.title,
    cam.location && cam.location.direction,
    cam.location && cam.location.orientation,
  ]
    .filter(Boolean)
    .join(' ');

  const normDir = stripDiacritics(dirText);
  if (
    /\b(west|north-west|northwest|south-west|southwest|w|nw|sw|zapad|severozapad|jihozapad)\b/i.test(
      normDir
    )
  ) {
    score += 45;
  }

  if (
    /\b(east|north-east|northeast|south-east|southeast|e|ne|se|vychod|severovychod|jihovychod)\b/i.test(
      normDir
    )
  ) {
    score -= 25;
  }

  return score;
}

function extractDirectionLabel(cam) {
  const raw = [
    cam.title,
    cam.location && cam.location.direction,
    cam.location && cam.location.orientation,
  ]
    .filter(Boolean)
    .join(' ');

  const norm = stripDiacritics(raw);
  if (/\b(north-west|northwest|nw|severozapad)\b/i.test(norm)) return 'SZ';
  if (/\b(south-west|southwest|sw|jihozapad)\b/i.test(norm)) return 'JZ';
  if (/\b(west|w|zapad)\b/i.test(norm)) return 'Z';
  return '';
}

function isVisionCapableModelName(name) {
  const lower = name.toLowerCase();
  if (!lower.startsWith('gemini-')) return false;
  if (lower.startsWith('gemini-2.5-')) return false;
  if (
    /(tts|audio|embedding|imagen|veo|aqa|bisect|robotics|computer-use|native-audio)/i.test(
      lower
    )
  ) {
    return false;
  }
  return true;
}

async function getGeminiCandidateQueue() {
  if (!GEMINI_API_KEY) return [];
  if (geminiCandidateQueue) return geminiCandidateQueue;

  const preferred = [
    'gemini-2.0-flash',
    'gemini-2.0-flash-lite',
    'gemini-flash-latest',
    'gemini-flash-lite-latest',
    'gemini-1.5-flash',
    'gemini-1.5-flash-8b',
  ];

  const found = [];

  try {
    const listUrl = buildUrl(
      ['generativelanguage', 'googleapis', 'com'],
      ['v1beta', 'models'],
      [['key', GEMINI_API_KEY]]
    );

    const res = await fetchWithTimeout(listUrl, {}, 12000);
    if (res.ok) {
      const data = await res.json();
      const available = (data.models || [])
        .filter((m) =>
          (m.supportedGenerationMethods || []).includes('generateContent')
        )
        .map((m) => String(m.name || '').replace(/^models\//, ''))
        .filter((name) => isVisionCapableModelName(name));

      for (const candidate of preferred) {
        if (available.includes(candidate) && !found.includes(candidate)) {
          found.push(candidate);
        }
      }

      for (const name of available) {
        if (!found.includes(name)) {
          found.push(name);
        }
      }
    }
  } catch {
    // Fallback na výchozí seznam
  }

  for (const fallbackModel of ['gemini-2.0-flash', 'gemini-2.0-flash-lite', 'gemini-1.5-flash']) {
    if (!found.includes(fallbackModel)) {
      found.push(fallbackModel);
    }
  }

  geminiCandidateQueue = found;
  activeGeminiModel = found[0] || null;
  return geminiCandidateQueue;
}

async function isNearSunsetInCzechia() {
  if (FORCE_RUN) {
    console.log('Spuštěno s --force: přeskakuji kontrolu času západu.');
    return true;
  }

  const url = buildUrl(
    ['api', 'open-meteo', 'com'],
    ['v1', 'forecast'],
    [
      ['latitude', '50.15'],
      ['longitude', '15.8'],
      ['daily', 'sunset'],
      ['timezone', 'Europe/Prague'],
      ['forecast_days', '1'],
    ]
  );

  const res = await fetchWithTimeout(url, {}, 12000);
  if (!res.ok) return true;
  const data = await res.json();

  const sunsetIso = data.daily && data.daily.sunset && data.daily.sunset[0];
  if (!sunsetIso) return true;

  const [, timePart] = sunsetIso.split('T');
  const [sunH, sunM] = timePart.split(':').map(Number);
  const sunsetMinutes = sunH * 60 + sunM;

  const nowPrague = new Date(
    new Date().toLocaleString('en-US', { timeZone: 'Europe/Prague' })
  );
  const nowMinutes = nowPrague.getHours() * 60 + nowPrague.getMinutes();

  const diff = nowMinutes - sunsetMinutes;
  const inWindow = diff >= -60 && diff <= 30;

  const pad = (n) => String(n).padStart(2, '0');
  console.log(
    `Západ v ČR: ${pad(sunH)}:${pad(sunM)}, aktuálně v ČR: ${pad(
      nowPrague.getHours()
    )}:${pad(nowPrague.getMinutes())} (rozdíl ${diff} min).`
  );

  return inWindow;
}

async function analyzeWithPixelFallback(imageBuffer) {
  const image = await Jimp.read(imageBuffer);
  image.resize({ w: 160, h: 90 });

  let warmScoreSum = 0;
  let skyPixels = 0;
  let totalSkySamples = 0;
  let darkSkyPixels = 0;
  let brightnessSum = 0;

  const maxY = Math.floor(image.height * 0.55);

  for (let y = 0; y < maxY; y++) {
    for (let x = 0; x < image.width; x++) {
      const hex = image.getPixelColor(x, y);
      const r = (hex >>> 24) & 255;
      const g = (hex >>> 16) & 255;
      const b = (hex >>> 8) & 255;

      const brightness = (r + g + b) / 3;
      totalSkySamples++;
      brightnessSum += brightness;

      if (brightness < 38) darkSkyPixels++;
      if (brightness < 28 || brightness > 245) continue;

      const warmDiff = r - b;
      const pinkDiff = r + b * 0.5 - g * 1.1;
      const pixelWarmth = Math.max(0, warmDiff * 0.8 + pinkDiff * 0.4);

      warmScoreSum += pixelWarmth;
      skyPixels++;
    }
  }

  const avgBrightness =
    totalSkySamples > 0 ? brightnessSum / totalSkySamples : 0;
  const darkRatio =
    totalSkySamples > 0 ? darkSkyPixels / totalSkySamples : 1;

  if (avgBrightness < 42 || darkRatio > 0.78 || skyPixels === 0) {
    return {
      rating: 0,
      category: 'tma',
      note: 'tma (automaticky rozpoznáno)',
      source: 'fallback',
    };
  }

  const avgWarmth = warmScoreSum / skyPixels;
  const rating = Math.max(
    5,
    Math.min(99, Math.round((avgWarmth / 68) * 100))
  );

  const category = rating >= 65 ? 'červánky' : 'šedivka';
  const note =
    rating >= 75
      ? 'červánky · syté teplé barvy na obzoru'
      : rating >= 50
      ? 'červánky · příjemné oranžovo-zlaté zabarvení mraků'
      : 'šedivka · tlumenější podvečerní obloha bez výrazných barev';

  return { rating, category, note, source: 'fallback' };
}

async function analyzeSunsetWithAI(imageBuffer, placeName, weather) {
  if (!GEMINI_API_KEY) {
    return analyzeWithPixelFallback(imageBuffer);
  }

  const candidates = await getGeminiCandidateQueue();
  const orderedModels = activeGeminiModel
    ? [activeGeminiModel, ...candidates.filter((m) => m !== activeGeminiModel)]
    : candidates;

  const base64Image = imageBuffer.toString('base64');
  const prompt = [
    'Jsi expert na hodnocení západů slunce a červánků z webkamer.',
    `Lokalita: ${placeName}. Oblačnost: nízká ${weather.cloud_low}%, střední ${weather.cloud_mid}%, vysoká ${weather.cloud_high}%.`,
    'Ohodnoť snímek pro aplikaci predikce západů slunce:',
    '- rating: celé číslo 0 až 100.',
    '  * 0: tma / noc / černý obraz / nefunkční kamera / hustá bílá mlha bez oblohy / interiér / bazén / silnice bez výhledu na oblohu.',
    '  * 1–30: zatažená šedivka, déšť, nudná obloha bez barev (pozor: noční pouliční lampy nebo světla města NEJSOU západ slunce, dej 0!).',
    '  * 31–60: lehký nádech oranžové/růžové nebo pěkný podvečer.',
    '  * 61–85: výrazné barevné červánky, nasvícené mraky.',
    '  * 86–100: mimořádně dramatický, ohnivý západ slunce.',
    '- category: přesně jedno slovo z možností: "červánky", "šedivka", "mlha", "tma", "výpadek".',
    '- summary: krátký český popis v 5–10 slovech (bez tečky na konci).',
    'Odpověz POUZE platným JSON objektem bez markdownu: {"rating": 0, "category": "tma", "summary": "..."}',
  ].join('\n');

  let lastError = null;

  for (const modelName of orderedModels) {
    try {
      const endpoint = buildUrl(
        ['generativelanguage', 'googleapis', 'com'],
        ['v1beta', 'models', `${modelName}:generateContent`],
        [['key', GEMINI_API_KEY]]
      );

      const res = await fetchWithTimeout(
        endpoint,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [
              {
                parts: [
                  { text: prompt },
                  {
                    inlineData: {
                      mimeType: 'image/jpeg',
                      data: base64Image,
                    },
                  },
                ],
              },
            ],
            generationConfig: {
              temperature: 0.1,
              responseMimeType: 'application/json',
            },
          }),
        },
        18000
      );

      if (!res.ok) {
        const errBody = await res.text();
        lastError = new Error(
          `Gemini API ${res.status} (${modelName}): ${errBody.slice(0, 120)}`
        );
        if (res.status === 404 || res.status === 400) {
          geminiCandidateQueue = candidates.filter((m) => m !== modelName);
          if (activeGeminiModel === modelName) {
            activeGeminiModel = geminiCandidateQueue[0] || null;
          }
          continue;
        }
        throw lastError;
      }

      const data = await res.json();
      const rawText =
        (data.candidates &&
          data.candidates[0] &&
          data.candidates[0].content &&
          data.candidates[0].content.parts &&
          data.candidates[0].content.parts[0] &&
          data.candidates[0].content.parts[0].text) ||
        '';
      const cleanedJson = rawText
        .trim()
        .replace(/^```json\s*/i, '')
        .replace(/^```\s*/i, '')
        .replace(/\s*```$/i, '')
        .trim();
      const parsed = JSON.parse(cleanedJson);

      activeGeminiModel = modelName;

      const category = ['červánky', 'šedivka', 'mlha', 'tma', 'výpadek'].includes(
        parsed.category
      )
        ? parsed.category
        : 'šedivka';

      const rating =
        category === 'tma' || category === 'výpadek'
          ? 0
          : Math.max(0, Math.min(100, Math.round(Number(parsed.rating) || 0)));

      const summary = String(parsed.summary || '').trim();
      const note = summary ? `${category} · ${summary}` : category;

      return { rating, category, note, source: modelName };
    } catch (err) {
      lastError = err;
    }
  }

  console.warn(
    `  (AI fallback pro ${placeName}: ${
      lastError ? lastError.message : 'žádný dostupný model'
    })`
  );
  return analyzeWithPixelFallback(imageBuffer);
}

async function fetchNearbyWindyWebcam(lat, lon) {
  const endpoint = buildUrl(
    ['api', 'windy', 'com'],
    ['webcams', 'api', 'v3', 'webcams'],
    [
      ['nearby', `${lat},${lon},30`],
      ['include', 'images,location'],
      ['limit', '15'],
    ]
  );

  const res = await fetchWithTimeout(
    endpoint,
    { headers: { 'x-windy-api-key': WINDY_API_KEY } },
    12000
  );

  if (!res.ok) {
    throw new Error(`Windy API chyba (${res.status}): ${await res.text()}`);
  }

  const data = await res.json();
  const withImage = (data.webcams || []).filter((w) =>
    Boolean(getBestCamImageUrl(w))
  );
  if (!withImage.length) return null;

  const filtered = withImage.filter(
    (w) => !isUnwantedWebcam(w) && Boolean(extractDirectionLabel(w))
  );
  if (!filtered.length) return null;

  filtered.sort((a, b) => scoreWestFacingWebcam(b) - scoreWestFacingWebcam(a));
  return filtered[0];
}

function cleanWindyTitle(rawTitle, municipality) {
  if (!rawTitle) return '';

  let clean = rawTitle
    .split('›')[0]
    .split(':')[0]
    .replace(
      /\b(north|south|east|west|north-west|north-east|south-west|south-east)\b/gi,
      ''
    )
    .replace(/\s+/g, ' ')
    .trim();

  if (municipality) {
    const normMuni = stripDiacritics(municipality);
    const normClean = stripDiacritics(clean);

    if (normClean === normMuni) return '';

    if (normClean.startsWith(`${normMuni} `)) {
      clean = clean.slice(municipality.length).replace(/^[-–,\s]+/, '').trim();
    }
    if (normClean.startsWith(`${normMuni}-`) || normClean.startsWith(`${normMuni} -`)) {
      clean = clean.replace(/^[^-–]+[-–]\s*/, '').trim();
    }
  }

  if (
    /^(prague|brno|pilsen|ostrava|liberec|hradec kralove|nad vltavou)$/i.test(
      stripDiacritics(clean)
    )
  ) {
    return '';
  }

  return clean.length > 26 ? `${clean.slice(0, 25).trim()}…` : clean;
}

async function resolveWebcamPlace(cam, spot) {
  const cacheKey = `${String(cam.webcamId || '')}|${spot.name}`;
  if (locationCache.has(cacheKey)) {
    return locationCache.get(cacheKey);
  }

  const lat = (cam.location && cam.location.latitude) || spot.lat;
  const lon = (cam.location && cam.location.longitude) || spot.lon;

  let municipality = spot.name || '';

  if (!municipality) {
    try {
      const geoUrl = buildUrl(
        ['nominatim', 'openstreetmap', 'org'],
        ['reverse'],
        [
          ['lat', lat],
          ['lon', lon],
          ['format', 'json'],
          ['accept-language', 'cs'],
        ]
      );

      const res = await fetchWithTimeout(
        geoUrl,
        { headers: { 'User-Agent': 'SunsetPredikceCollector/1.0' } },
        8000
      );

      if (res.ok) {
        const data = await res.json();
        const addr = data.address || {};
        municipality =
          addr.city ||
          addr.town ||
          addr.village ||
          addr.municipality ||
          addr.hamlet ||
          '';
      }
    } catch {
      // Záložně zůstane prázdné
    }
  }

  const basePlace = municipality || spot.name;
  const shortDetail = cleanWindyTitle(cam.title, basePlace);
  const dir = extractDirectionLabel(cam);

  let resolvedPlace =
    shortDetail && stripDiacritics(shortDetail) !== stripDiacritics(basePlace)
      ? `${basePlace} (${shortDetail})`
      : basePlace;

  if (dir) {
    resolvedPlace = `${resolvedPlace} · ${dir}`;
  }

  locationCache.set(cacheKey, resolvedPlace);
  return resolvedPlace;
}

async function fetchCurrentWeather(lat, lon) {
  const endpoint = buildUrl(
    ['api', 'open-meteo', 'com'],
    ['v1', 'forecast'],
    [
      ['latitude', lat],
      ['longitude', lon],
      [
        'current',
        'cloud_cover,cloud_cover_low,cloud_cover_mid,cloud_cover_high,relative_humidity_2m,visibility',
      ],
    ]
  );

  const res = await fetchWithTimeout(endpoint, {}, 12000);
  if (!res.ok) throw new Error('Chyba Open-Meteo');
  const data = await res.json();
  const c = data.current || {};

  return {
    cloud_low: Math.round(c.cloud_cover_low || 0),
    cloud_mid: Math.round(c.cloud_cover_mid || 0),
    cloud_high: Math.round(c.cloud_cover_high || 0),
    humidity: Math.round(c.relative_humidity_2m || 0),
    visibility_km: Math.round(((c.visibility || 10000) / 1000) * 10) / 10,
  };
}

async function uploadImageToSupabase(buffer, fileName) {
  const uploadUrl = `${SUPABASE_URL}/storage/v1/object/webcam-shots/${fileName}`;
  const res = await fetchWithTimeout(
    uploadUrl,
    {
      method: 'POST',
      headers: {
        apikey: SUPABASE_SECRET_KEY,
        Authorization: `Bearer ${SUPABASE_SECRET_KEY}`,
        'Content-Type': 'image/jpeg',
        'x-upsert': 'true',
      },
      body: buffer,
    },
    18000
  );

  if (!res.ok) {
    throw new Error(`Chyba Supabase Storage (${res.status}): ${await res.text()}`);
  }

  return `${SUPABASE_URL}/storage/v1/object/public/webcam-shots/${fileName}`;
}

async function insertCaptureRow(row) {
  const headers = {
    apikey: SUPABASE_SECRET_KEY,
    Authorization: `Bearer ${SUPABASE_SECRET_KEY}`,
    'Content-Type': 'application/json',
    Prefer: 'return=minimal',
  };

  const res = await fetchWithTimeout(
    `${SUPABASE_URL}/rest/v1/sunset_captures`,
    {
      method: 'POST',
      headers,
      body: JSON.stringify(row),
    },
    12000
  );

  if (res.ok) return;

  const errText = await res.text();
  if (Object.prototype.hasOwnProperty.call(row, 'visibility_km')) {
    const { visibility_km: _ignored, ...rowWithoutVis } = row;
    const retryRes = await fetchWithTimeout(
      `${SUPABASE_URL}/rest/v1/sunset_captures`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify(rowWithoutVis),
      },
      12000
    );
    if (retryRes.ok) return;
    throw new Error(
      `Chyba zápisu do Supabase DB (${retryRes.status}): ${await retryRes.text()}`
    );
  }

  throw new Error(`Chyba zápisu do Supabase DB (${res.status}): ${errText}`);
}

async function run() {
  const candidates = await getGeminiCandidateQueue();
  console.log(
    `Spouštím sběr webkamer pro Červánky (${
      candidates.length > 0
        ? `Gemini Vision kandidáti: ${candidates.slice(0, 3).join(', ')}`
        : 'lokální analýza obrazu'
    })...`
  );

  if (!WINDY_API_KEY) {
    console.error(
      'Chybí WINDY_API_KEY (nebo v KLICE). Nastav ho do .env, klice.env nebo proměnných prostředí.'
    );
    process.exit(1);
  }
  if (!SUPABASE_SECRET_KEY) {
    console.error(
      'Chybí SUPABASE_SECRET_KEY (nebo v KLICE). Nastav ho do .env, klice.env nebo proměnných prostředí.'
    );
    process.exit(1);
  }

  const shouldCollect = await isNearSunsetInCzechia();
  if (!shouldCollect) {
    console.log('Teď není čas západu slunce (použij --force pro vynucený běh).');
    return;
  }

  for (const spot of TARGET_SPOTS) {
    try {
      const cam = await fetchNearbyWindyWebcam(spot.lat, spot.lon);
      if (!cam) {
        console.log(`- ${spot.name}: žádná vhodná kamera Z/SZ/JZ v okolí`);
        continue;
      }

      const imageUrl = getBestCamImageUrl(cam);
      if (!imageUrl || !imageUrl.startsWith('http')) continue;

      const imgRes = await fetchWithTimeout(imageUrl, {}, 18000);
      if (!imgRes.ok) {
        throw new Error(`Nepodařilo se stáhnout snímek (${imgRes.status})`);
      }
      const arrayBuf = await imgRes.arrayBuffer();
      const buffer = Buffer.from(arrayBuf);

      const camLat = (cam.location && cam.location.latitude) || spot.lat;
      const camLon = (cam.location && cam.location.longitude) || spot.lon;

      const [weather, placeName] = await Promise.all([
        fetchCurrentWeather(camLat, camLon),
        resolveWebcamPlace(cam, spot),
      ]);

      const analysis = await analyzeSunsetWithAI(buffer, placeName, weather);

      if (analysis.category === 'výpadek') {
        console.log(`- ${placeName}: vyhodnoceno jako výpadek/nevhodné, přeskakuji uložení`);
        continue;
      }

      const now = new Date();
      const dateFolder = now.toISOString().slice(0, 10);
      const timeStamp = now.toISOString().slice(11, 23).replace(/[:.]/g, '-');
      const fileName = `${dateFolder}/cam-${cam.webcamId}/${timeStamp}Z.jpg`;
      const publicUrl = await uploadImageToSupabase(buffer, fileName);

      await insertCaptureRow({
        cam_name: placeName,
        captured_at: now.toISOString(),
        image_url: publicUrl,
        rating: analysis.rating,
        cloud_low: weather.cloud_low,
        cloud_mid: weather.cloud_mid,
        cloud_high: weather.cloud_high,
        humidity: weather.humidity,
        visibility_km: weather.visibility_km,
        note: analysis.note,
      });

      console.log(
        `✓ [${fileName}] ${placeName} -> Rating ${analysis.rating}/100 [${analysis.category}] (${analysis.source})`
      );

      if (GEMINI_API_KEY) {
        await sleep(600);
      }
    } catch (err) {
      console.error(`✗ ${spot.name}:`, err.message);
    }
  }

  console.log('Hotovo!');
}

run();
