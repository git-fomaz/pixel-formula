import { createClient } from 'redis';
import { PREDICTION_RACES } from '../server/prediction-calendar.mjs';

import { getTelegramUser } from '../server/telegram-user.mjs';

const SEASON = '2026';
type PredictionMode = 'race' | 'qualifying';

const PREDICTION_DRIVERS = new Set([
  'Lando Norris', 'Oscar Piastri', 'George Russell', 'Kimi Antonelli',
  'Max Verstappen', 'Isack Hadjar', 'Charles Leclerc', 'Lewis Hamilton',
  'Alex Albon', 'Carlos Sainz', 'Liam Lawson', 'Arvid Lindblad',
  'Fernando Alonso', 'Lance Stroll', 'Pierre Gasly', 'Franco Colapinto',
  'Rafael Camara', 'Oliver Bearman', 'Nico Hulkenberg', 'Gabriel Bortoleto',
  'Valtteri Bottas', 'Sergio Perez',
]);

type PredictionRace = typeof PREDICTION_RACES[number];

function getAvailablePredictionRace(publishedRound: number): PredictionRace | null {
  return PREDICTION_RACES.find((race) => race.unlockAfterRound === publishedRound) ?? null;
}

function predictionRaceId(race: PredictionRace, mode: PredictionMode): string {
  return mode === 'qualifying' ? `${race.id}-q` : race.id;
}

function isPredictionOpen(race: PredictionRace, mode: PredictionMode, now: number): boolean {
  const deadline = mode === 'qualifying' ? race.qualifyingDeadline : race.raceDeadline;
  return now < Date.parse(deadline);
}

function getRedis() {
  return createClient({ url: process.env.REDIS_URL });
}

async function getCurrentRace(redis: ReturnType<typeof getRedis>) {
  const records = await redis.mGet([
    `f1:${SEASON}:last`,
    ...PREDICTION_RACES.map(race => `pf:${SEASON}:results:${race.id}`),
  ]);

  let latestRound = 0;
  for (const raw of records) {
    if (!raw) continue;
    const result = JSON.parse(raw);
    const round = Number(result.round);
    if (Number.isInteger(round) && Array.isArray(result.results) && result.results.length >= 5) {
      latestRound = Math.max(latestRound, round);
    }
  }
  return getAvailablePredictionRace(latestRound);
}

export default async function handler(req: any, res: any) {
  res.setHeader('Cache-Control', 'no-store');
  const publicStatus = req.method === 'GET' && req.query?.status === 'current';
  if (req.method !== 'GET' && req.method !== 'POST') return res.status(405).end();

  const initData = req.headers['x-telegram-init-data'];
  const user = !publicStatus && typeof initData === 'string' ? getTelegramUser(initData) : null;
  if (!publicStatus && !user) {
    return res.status(401).json({ error: 'Открой игру заново через Telegram.' });
  }

  const redis = getRedis();
  try {
    await redis.connect();

    if (publicStatus) {
      return res.status(200).json({ race: await getCurrentRace(redis) });
    }

    const userId = user!.id;
    if (req.method === 'POST') {
      const { raceId, picks } = req.body || {};
      if (typeof raceId !== 'string' || !raceId || !Array.isArray(picks) || picks.length !== 5) {
        return res.status(400).json({ error: 'raceId and picks[5] required' });
      }

      const race = await getCurrentRace(redis);
      const mode: PredictionMode | null = raceId === race?.id
        ? 'race'
        : race && raceId === predictionRaceId(race, 'qualifying') ? 'qualifying' : null;

      if (!race || !mode) {
        return res.status(403).json({ error: 'Приём прогнозов на этот этап не открыт' });
      }
      if (!isPredictionOpen(race, mode, Date.now())) {
        return res.status(403).json({ error: 'Приём прогнозов на этот этап завершён' });
      }
      if (new Set(picks).size !== 5 || !picks.every((p) =>
        typeof p === 'string' && PREDICTION_DRIVERS.has(p)
      )) {
        return res.status(400).json({ error: 'Выбери пять разных пилотов' });
      }

      const key = `pf:${SEASON}:pred:${userId}:${raceId}`;
      const payload = {
        userId,
        raceId,
        picks,
        savedAt: new Date().toISOString(),
      };

      await redis.set(key, JSON.stringify(payload));
      // Index for leaderboard
      await redis.sAdd(`pf:${SEASON}:users`, userId);

      return res.status(200).json({ ok: true, prediction: payload });
    }

    if (req.method === 'GET') {
      const { raceId } = req.query || {};
      if (typeof raceId !== 'string' || !raceId) {
        return res.status(400).json({ error: 'raceId required' });
      }
      const key = `pf:${SEASON}:pred:${userId}:${raceId}`;
      const raw = await redis.get(key);
      if (!raw) return res.status(404).json({ error: 'Not found' });
      return res.status(200).json(JSON.parse(raw));
    }

    return res.status(405).json({ error: 'Method not allowed' });
  } catch (err: any) {
    console.error(err);
    return res.status(500).json({ error: err.message || 'Failed' });
  } finally {
    await redis.quit().catch(() => {});
  }
}
