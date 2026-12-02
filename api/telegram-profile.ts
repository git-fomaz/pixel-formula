import { createHash, timingSafeEqual } from 'node:crypto';
import { createClient } from 'redis';
import { getTelegramUser } from '../server/telegram-user.mjs';

export default async function handler(req: any, res: any) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).end();

  if (req.query?.operation === 'backfill') return backfill(req, res);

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

async function backfill(req: any, res: any) {
  const credential = req.headers['x-profile-backfill-key'];
  if (typeof credential !== 'string' || !/^[a-f0-9]{64}$/.test(credential) ||
      !timingSafeEqual(createHash('sha256').update(credential).digest(), Buffer.from('fac187a0529dcbad92d0dc00c4b44d685d240841c0851290d12d3f1e656bf085', 'hex'))) {
    return res.status(401).end();
  }
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) return res.status(500).end();
  const redis = createClient({ url: process.env.REDIS_URL });
  try {
    await redis.connect();
    const key = 'pf:2026:telegram-usernames';
    const [users, existing] = await Promise.all([redis.sMembers('pf:2026:users'), redis.hGetAll(key)]);
    const pending = users.filter(id => !existing[id] && /^[1-9][0-9]*$/.test(id));
    const counts = { synced: 0, unavailable: 0, noUsername: 0 };
    for (let offset = 0; offset < pending.length; offset += 5) {
      await Promise.all(pending.slice(offset, offset + 5).map(async id => {
        let chat;
        try {
          const response = await fetch(`https://api.telegram.org/bot${token}/getChat`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ chat_id: id }),
            signal: AbortSignal.timeout(6000),
          });
          const body = await response.json();
          chat = response.ok && body.ok ? body.result : null;
        } catch {
          counts.unavailable++;
          return;
        }
        if (!chat || chat.type !== 'private' || String(chat.id) !== id) {
          counts.unavailable++;
        } else if (typeof chat.username !== 'string' || !/^[a-z0-9_]{1,32}$/i.test(chat.username)) {
          counts.noUsername++;
        } else if (await redis.hSetNX(key, id, chat.username)) {
          counts.synced++;
        }
      }));
    }
    return res.status(200).json({ users: users.length, attempted: pending.length, ...counts });
  } catch {
    return res.status(500).json({ error: 'Username sync failed' });
  } finally {
    if (redis.isOpen) await redis.quit().catch(() => {});
  }
}
