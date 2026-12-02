import { createClient } from 'redis';
import { getTelegramUser } from '../server/telegram-user.mjs';

export default async function handler(req: any, res: any) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).end();

  const initData = req.headers['x-telegram-init-data'];
  const user = typeof initData === 'string' ? getTelegramUser(initData) : null;
  if (!user) return res.status(401).json({ error: 'Invalid Telegram session' });

  const redis = createClient({ url: process.env.REDIS_URL });
  try {
    await redis.connect();
    const key = 'pf:2026:telegram-usernames';
    if (user.username) await redis.hSet(key, user.id, user.username);
    else await redis.hDel(key, user.id);
    return res.status(204).end();
  } catch (error) {
    console.error(error);
    return res.status(500).json({ error: 'Profile sync failed' });
  } finally {
    if (redis.isOpen) await redis.quit().catch(() => {});
  }
}
