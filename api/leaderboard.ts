import { createClient } from 'redis';

import { PREDICTION_RACES } from '../server/prediction-calendar.mjs';

const STAGES = [...PREDICTION_RACES].reverse().concat({
  id: 'las-vegas-2026', name: 'Гран-при Лас-Вегаса', round: 21,
});

const SEASON = '2026';

function getRedis() {
  return createClient({ url: process.env.REDIS_URL });
}

export default async function handler(req: any, res: any) {
  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const redis = getRedis();
  try {
    await redis.connect();

    const userIds = await redis.sMembers(`pf:${SEASON}:users`);
    const names = await redis.hGetAll(`pf:${SEASON}:telegram-usernames`);
    // Admin-provided display name until this player signs in with Telegram.
    if (!names['565701703']) names['565701703'] = 'kitsunnya';
    const usernameCounts = new Map<string, number>();
    for (const id of userIds) {
      const username = names[id]?.toLowerCase();
      if (username) usernameCounts.set(username, (usernameCounts.get(username) ?? 0) + 1);
    }
    const displayName = (id: string) => {
      const username = names[id];
      return username && usernameCounts.get(username.toLowerCase()) === 1 ? `@${username}` : `Игрок ${id}`;
    };

    if (req.query?.scope === 'stage') {
      res.setHeader('Cache-Control', 'no-store');
      const keys = STAGES.flatMap(stage => [
        `pf:${SEASON}:results:${stage.id}`, `f1:${SEASON}:round:${stage.round}`,
        `pf:${SEASON}:results:${stage.id}-q`,
      ]);
      const classifications = await redis.mGet(keys);
      const stage = STAGES.find((_, i) => {
        return classifications.slice(i * 3, i * 3 + 3).some(raw => raw && JSON.parse(raw).results?.length >= 5);
      });
      if (!stage || !userIds.length) {
        return res.status(200).json({ stage: stage ?? null, players: [] });
      }

      const scores = await redis.mGet(userIds.flatMap(uid => [
        `pf:${SEASON}:result:${uid}:${stage.id}-q`, `pf:${SEASON}:result:${uid}:${stage.id}`,
      ]));
      const players = userIds.flatMap((uid, i) => {
        const qualifying = scores[i * 2] ? JSON.parse(scores[i * 2]!) : null;
        const race = scores[i * 2 + 1] ? JSON.parse(scores[i * 2 + 1]!) : null;
        if (!qualifying && !race) return [];
        return [{
          userId: uid,
          name: displayName(uid),
          points: (qualifying?.points ?? 0) + (race?.points ?? 0),
          exact: (qualifying?.exact ?? 0) + (race?.exact ?? 0),
          qualifying: qualifying?.points ?? null,
          race: race?.points ?? null,
        }];
      });
      players.sort((a, b) => b.points - a.points || b.exact - a.exact || a.name.localeCompare(b.name));
      return res.status(200).json({
        stage: { id: stage.id, name: stage.name, round: stage.round },
        players: players.map((player, i) => ({ ...player, pos: i + 1 })),
      });
    }

    const rows = await Promise.all(
      userIds.map(async (uid) => {
        const total = Number(await redis.get(`pf:${SEASON}:total:${uid}`) || 0);
        return {
          userId: uid,
          name: displayName(uid),
          points: total,
          exact: 0,
        };
      })
    );

    rows.sort((a, b) => b.points - a.points);
    const ranked = rows.map((r, i) => ({ ...r, pos: i + 1 }));

    return res.status(200).json({ season: SEASON, players: ranked });
  } catch (err: any) {
    console.error(err);
    return res.status(500).json({ error: err.message || 'Failed' });
  } finally {
    await redis.quit().catch(() => {});
  }
}
