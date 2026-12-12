import { Jimp } from 'jimp';

const SUPABASE_URL =
  process.env.SUPABASE_URL || 'https://njasbhbdktbkwzxsluqn.supabase.co';
const SUPABASE_SECRET_KEY = process.env.SUPABASE_SECRET_KEY;
const WINDY_API_KEY = process.env.WINDY_API_KEY;

const FORCE_RUN = process.argv.includes('--force');

const TARGET_SPOTS = [
  { name: 'Krkonoše / Černá hora', lat: 50.6525, lon: 15.7419 },
  { name: 'Hradec Králové / Kunětická hora', lat: 50.0803, lon: 15.8128 },
  { name: 'Ještěd / Liberec', lat: 50.7327, lon: 14.9848 },
  { name: 'Praděd / Jeseníky', lat: 50.0831, lon: 17.2311 },
  { name: 'Lysá hora / Beskydy', lat: 49.5458, lon: 18.4472 },
  { name: 'Šumava / Lipno', lat: 48.6411, lon: 14.2286 },
  { name: 'Praha / Petřín', lat: 50.0835, lon: 14.3951 },
  { name: 'Pálava / Jižní Morava', lat: 48.8672, lon: 16.6358 },
];

async function isNearSunsetInCzechia() {
  if (FORCE_RUN) {
    console.log('Spuštěno s --force: přeskakuji kontrolu času západu.');
    return true;
  }

  // Referenční bod uprostřed ČR (okolí Hradce Králové / Pardubic)
  const url =
    'https://api.open-meteo.com/v1/forecast?latitude=50.15&longitude=15.8' +
    '&daily=sunset&timezone=Europe%2FPrague&forecast_days=1';

  const res = await fetch(url);
  if (!res.ok) return true;
  const data = await res.json();

  const sunsetIso = data.daily?.sunset?.[0];
  if (!sunsetIso) return true;

  // Vytáhneme lokální čas západu v minutách od půlnoci
  const [, timePart] = sunsetIso.split('T');
  const [sunH, sunM] = timePart.split(':').map(Number);
  const sunsetMinutes = sunH * 60 + sunM;

  // Aktuální čas v Europe/Prague v minutách od půlnoci
  const nowPrague = new Date(
    new Date().toLocaleString('en-US', { timeZone: 'Europe/Prague' })
  );
  const nowMinutes = nowPrague.getHours() * 60 + nowPrague.getMinutes();

  // Okno: 45 min před západem až 25 min po západu
  const diff = nowMinutes - sunsetMinutes;
  const inWindow = diff >= -45 && diff <= 25;

  const pad = (n) => String(n).padStart(2, '0');
  console.log(
    `Západ v ČR: ${pad(sunH)}:${pad(sunM)}, aktuálně v ČR: ${pad(
      nowPrague.getHours()
    )}:${pad(nowPrague.getMinutes())} (rozdíl ${diff} min).`
  );

  return inWindow;
}

async function rateSunsetImage(imageBuffer) {
  const image = await Jimp.read(imageBuffer);
  image.resize({ w: 160, h: 90 });

  let warmScoreSum = 0;
  let skyPixels = 0;
  const maxY = Math.floor(image.height * 0.55);

  for (let y = 0; y < maxY; y++) {
    for (let x = 0; x < image.width; x++) {
      const hex = image.getPixelColor(x, y);
      const r = (hex >>> 24) & 255;
      const g = (hex >>> 16) & 255;
      const b = (hex >>> 8) & 255;

      const brightness = (r + g + b) / 3;
      if (brightness < 25 || brightness > 245) continue;

      const warmDiff = r - b;
      const pinkDiff = r + b * 0.5 - g * 1.1;
      const pixelWarmth = Math.max(0, warmDiff * 0.8 + pinkDiff * 0.4);

      warmScoreSum += pixelWarmth;
      skyPixels++;
    }
  }

  if (skyPixels === 0) return 10;
  const avgWarmth = warmScoreSum / skyPixels;
  return Math.max(5, Math.min(99, Math.round((avgWarmth / 68) * 100)));
}

async function fetchNearbyWindyWebcam(lat, lon) {
  const url =
    `https://api.windy.com/webcams/api/v3/webcams?nearby=${lat},${lon},25` +
    `&include=images,location&limit=5`;

  const res = await fetch(url, {
    headers: { 'x-windy-api-key': WINDY_API_KEY },
  });

  if (!res.ok) {
    throw new Error(`Windy API chyba (${res.status}): ${await res.text()}`);
  }

  const data = await res.json();
  const webcams = data.webcams ?? [];
  return (
    webcams.find((w) => w.status === 'active' && w.images?.current?.preview) ??
    webcams[0] ??
    null
  );
}

async function fetchCurrentWeather(lat, lon) {
  const url =
    `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}` +
    `&current=cloud_cover,cloud_cover_low,cloud_cover_mid,cloud_cover_high,relative_humidity_2m,visibility`;

  const res = await fetch(url);
  if (!res.ok) throw new Error('Open-Meteo chyba');
  const data = await res.json();
  const c = data.current ?? {};

  return {
    cloud_low: Math.round(c.cloud_cover_low ?? 0),
    cloud_mid: Math.round(c.cloud_cover_mid ?? 0),
    cloud_high: Math.round(c.cloud_cover_high ?? 0),
    humidity: Math.round(c.relative_humidity_2m ?? 0),
    visibility_km: Math.round(((c.visibility ?? 10000) / 1000) * 10) / 10,
  };
}

async function uploadImageToSupabase(buffer, fileName) {
  const uploadUrl = `${SUPABASE_URL}/storage/v1/object/webcam-shots/${fileName}`;
  const res = await fetch(uploadUrl, {
    method: 'POST',
    headers: {
      apikey: SUPABASE_SECRET_KEY,
      Authorization: `Bearer ${SUPABASE_SECRET_KEY}`,
      'Content-Type': 'image/jpeg',
      'x-upsert': 'true',
    },
    body: buffer,
  });

  if (!res.ok) {
    throw new Error(`Supabase Storage chyba (${res.status}): ${await res.text()}`);
  }

  return `${SUPABASE_URL}/storage/v1/object/public/webcam-shots/${fileName}`;
}

async function insertCaptureRow(row) {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/sunset_captures`, {
    method: 'POST',
    headers: {
      apikey: SUPABASE_SECRET_KEY,
      Authorization: `Bearer ${SUPABASE_SECRET_KEY}`,
      'Content-Type': 'application/json',
      Prefer: 'return=minimal',
    },
    body: JSON.stringify(row),
  });

  if (!res.ok) {
    throw new Error(`Supabase DB insert chyba (${res.status}): ${await res.text()}`);
  }
}

function buildNote(rating, w) {
  if (rating >= 75) return 'Výrazné červánky a syté teplé barvy na obzoru';
  if (rating >= 50) return 'Příjemné oranžovo-zlaté zabarvení mraků';
  if (w.cloud_low > 65) return 'Nízká oblačnost zakryla přímý svit slunce';
  return 'Tlumenější podvečerní obloha bez výrazných barev';
}

async function run() {
  console.log('Spouštím sběr webkamer pro Červánky...');

  const shouldCollect = await isNearSunsetInCzechia();
  if (!shouldCollect) {
    console.log('Teď není čas západu slunce (použij --force pro vynucený běh).');
    return;
  }

  for (const spot of TARGET_SPOTS) {
    try {
      const cam = await fetchNearbyWindyWebcam(spot.lat, spot.lon);
      if (!cam) {
        console.log(`- ${spot.name}: žádná kamera v okolí`);
        continue;
      }

      const imageUrl = cam.images?.current?.preview;
      if (!imageUrl) continue;

      const imgRes = await fetch(imageUrl);
      const arrayBuf = await imgRes.arrayBuffer();
      const buffer = Buffer.from(arrayBuf);

      const rating = await rateSunsetImage(buffer);
      const weather = await fetchCurrentWeather(
        cam.location?.latitude ?? spot.lat,
        cam.location?.longitude ?? spot.lon
      );

      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const fileName = `cam-${cam.webcamId}-${stamp}.jpg`;
      const publicUrl = await uploadImageToSupabase(buffer, fileName);

      await insertCaptureRow({
        cam_name: cam.title || spot.name,
        captured_at: new Date().toISOString(),
        image_url: publicUrl,
        rating,
        cloud_low: weather.cloud_low,
        cloud_mid: weather.cloud_mid,
        cloud_high: weather.cloud_high,
        humidity: weather.humidity,
        visibility_km: weather.visibility_km,
        note: buildNote(rating, weather),
      });

      console.log(`✓ ${cam.title || spot.name} -> Rating ${rating}/100 uloženo`);
    } catch (err) {
      console.error(`✗ ${spot.name}:`, err.message);
    }
  }

  console.log('Hotovo!');
}

run();