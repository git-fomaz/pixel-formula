import { createClient } from 'redis';
import scoreAll from './score-all';
import { PREDICTION_RACES } from '../server/prediction-calendar.mjs';

const JOLPICA_BASE = 'https://api.jolpi.ca/ergast/f1';
const SEASON = '2026';

interface JolpicaResult {
  position: string;
  points: string;
  Driver: { driverId: string; givenName: string; familyName: string; code?: string };
  Constructor: { constructorId: string; name: string };
  status: string;
}

interface JolpicaRace {
  round: string;
  raceName: string;
  date: string;
  Results: JolpicaResult[];
}

async function fetchJolpicaResults(round?: string): Promise<JolpicaRace | null> {
  const path = round ? `${SEASON}/${round}/results.json` : `${SEASON}/last/results.json`;
  const url = `${JOLPICA_BASE}/${path}`;

  const res = await fetch(url, {
    signal: AbortSignal.timeout(8000),
    headers: { 'User-Agent': 'PixelFormula/1.0 (https://github.com/git-fomaz/pixel-formula)' },
  });

  if (!res.ok) {
    throw new Error(`Jolpica ${res.status}: ${await res.text()}`);
  }

  const data = await res.json();
  const race = data?.MRData?.RaceTable?.Races?.[0];
  return race || null;
}

function normalizeResults(race: JolpicaRace) {
  return {
    season: SEASON,
    round: race.round,
    raceName: race.raceName,
    date: race.date,
    syncedAt: new Date().toISOString(),
    results: race.Results.map((r) => ({
      position: Number(r.position),
      points: Number(r.points),
      driverId: r.Driver.driverId,
      name: `${r.Driver.givenName} ${r.Driver.familyName}`,
      code: r.Driver.code || null,
      constructor: r.Constructor.name,
      status: r.status,
    })),
  };
}

const ROUND_TO_RACE: Record<string, string> = {
  '21': 'las-vegas-2026',
  '22': 'qatar-2026',
  '23': 'abu-dhabi-2026',
};

export default async function handler(req: any, res: any) {
  const isCron = !!process.env.CRON_SECRET && req.headers.authorization === 'Bearer ' + process.env.CRON_SECRET;
  const secret = process.env.SYNC_SECRET;
  if (!isCron && (!secret || req.headers['x-sync-secret'] !== secret)) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  const redis = createClient({ url: process.env.REDIS_URL });
  try {
    await redis.connect();

    if (isCron && req.method === 'GET' && !req.query?.round) {
      if (!process.env.SCORE_SECRET) return res.status(500).json({ error: 'Missing scoring configuration' });
      const report: any[] = [];
      for (const race of PREDICTION_RACES) {
        for (const qualifying of [true, false]) {
          const raceId = race.id + (qualifying ? '-q' : '');
          const deadline = qualifying ? race.qualifyingDeadline : race.raceDeadline;
          if (Date.now() < Date.parse(deadline) + 3 * 3600000) continue;
          try {
            const key = `pf:${SEASON}:results:${raceId}`;
            let raw = await redis.get(key);
            if (!raw && !qualifying) raw = await redis.get(`f1:${SEASON}:round:${race.round}`);
            if (!raw) {
              if (qualifying) {
                const response = await fetch(`${JOLPICA_BASE}/${SEASON}/${race.round}/qualifying.json`, { signal: AbortSignal.timeout(8000) });
                if (!response.ok) throw new Error('Qualifying source unavailable');
                const data = await response.json();
                const event = data?.MRData?.RaceTable?.Races?.[0];
                if (Number(event?.round) !== race.round || !Array.isArray(event?.QualifyingResults)) throw new Error('Qualifying pending');
                raw = JSON.stringify({ season: SEASON, round: String(race.round), raceId, session: 'qualifying', raceName: event.raceName, results: event.QualifyingResults.map((r: any) => ({ position: Number(r.position), name: r.Driver.givenName + ' ' + r.Driver.familyName })) });
              } else {
                const event = await fetchJolpicaResults(String(race.round));
                if (!event || Number(event.round) !== race.round || !Array.isArray(event.Results)) throw new Error('Race pending');
                raw = JSON.stringify(normalizeResults(event));
              }
            }
            const payload = JSON.parse(raw);
            const rows = payload.results;
            if (!Array.isArray(rows) || rows.length < 5 || rows.slice(0, 5).some((r: any, i: number) => Number(r.position) !== i + 1 || typeof r.name !== 'string' || !r.name.trim()) || new Set(rows.slice(0, 5).map((r: any) => r.name)).size !== 5) throw new Error('Invalid classification');
            await redis.set(key, raw, { NX: true });
            const stored = await redis.get(key);
            if (!stored || JSON.stringify(JSON.parse(stored).results.slice(0, 5).map((r: any) => r.name)) !== JSON.stringify(rows.slice(0, 5).map((r: any) => r.name))) throw new Error('Classification conflict');
            if (!qualifying) {
              await redis.set(`f1:${SEASON}:round:${race.round}`, stored, { NX: true });
              await redis.sAdd(`f1:${SEASON}:rounds`, String(race.round));
              await redis.eval(`local old=redis.call('GET',KEYS[1]); if not old or tonumber(cjson.decode(old).round)<tonumber(ARGV[1]) then redis.call('SET',KEYS[1],ARGV[2]) end; return 1`, { keys: [`f1:${SEASON}:last`], arguments: [String(race.round), stored] });
            }
            let status = 200;
            let body: any;
            const response = { status(n: number) { status = n; return this; }, json(value: any) { body = value; return value; }, end() {} };
            await scoreAll({ method: 'POST', headers: {}, body: { raceId, secret: process.env.SCORE_SECRET } }, response);
            report.push({ raceId, status, ...body });
          } catch (error: any) {
            report.push({ raceId, error: error.message });
          }
        }
      }
      console.log('Automatic settlement', JSON.stringify(report));
      return res.status(report.some(r => r.error || r.status !== 200) ? 503 : 200).json({ report });
    }

    // Manual injection via POST body
    if (req.method === 'POST' && req.body?.results) {
      const { round = '21', raceName = 'Las Vegas Grand Prix', date = '2026-11-22', results } = req.body;
      const payload = {
        season: SEASON,
        round: String(round),
        raceName,
        date,
        syncedAt: new Date().toISOString(),
        results,
      };

      await redis.set(`f1:${SEASON}:round:${payload.round}`, JSON.stringify(payload));
      await redis.set(`f1:${SEASON}:last`, JSON.stringify(payload));
      await redis.sAdd(`f1:${SEASON}:rounds`, payload.round);

      const raceId = ROUND_TO_RACE[payload.round];
      if (raceId) {
        await redis.set(`pf:${SEASON}:results:${raceId}`, JSON.stringify(payload));
      }

      await redis.quit();
      return res.status(200).json({ ok: true, stored: payload, raceId: raceId || null });
    }

    // Normal Jolpica sync
    const round = (req.query?.round as string) || undefined;
    const race = await fetchJolpicaResults(round);
    if (!race) {
      await redis.quit();
      return res.status(404).json({ error: 'No race results found' });
    }

    const payload = normalizeResults(race);
    await redis.set(`f1:${SEASON}:round:${payload.round}`, JSON.stringify(payload));
    await redis.set(`f1:${SEASON}:last`, JSON.stringify(payload));
    await redis.sAdd(`f1:${SEASON}:rounds`, payload.round);

    await redis.quit();
    return res.status(200).json({ ok: true, stored: payload });
  } catch (err: any) {
    console.error(err);
    return res.status(500).json({ error: err.message || 'Sync failed' });
  } finally {
    await redis.quit().catch(() => {});
  }
}
