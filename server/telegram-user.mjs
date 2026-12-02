import { createHmac, timingSafeEqual } from 'node:crypto';

export function getTelegramUser(initData) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) return null;
  const params = new URLSearchParams(initData);
  const hash = params.get('hash');
  if (!hash || !/^[0-9a-f]{64}$/i.test(hash)) return null;
  params.delete('hash');
  params.sort();
  const data = Array.from(params, ([key, value]) => key + '=' + value).join('\n');
  const secret = createHmac('sha256', 'WebAppData').update(token).digest();
  const expected = createHmac('sha256', secret).update(data).digest();
  if (!timingSafeEqual(expected, Buffer.from(hash, 'hex'))) return null;
  const age = Date.now() / 1000 - Number(params.get('auth_date'));
  if (!Number.isFinite(age) || age < -60 || age > 86400) return null;
  try {
    const { id, username } = JSON.parse(params.get('user') || '{}');
    if (!Number.isSafeInteger(id) || id <= 0) return null;
    return {
      id: String(id),
      username: typeof username === 'string' && /^[a-z0-9_]{1,32}$/i.test(username) ? username : null,
    };
  } catch {
    return null;
  }
}

