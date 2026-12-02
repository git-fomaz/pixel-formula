import { telegramRewardHeaders } from './cardTokens';

let sync: Promise<void> | null = null;

export function syncTelegramProfile(): Promise<void> {
  const headers = telegramRewardHeaders();
  if (!headers) return Promise.resolve();
  sync ??= fetch('/api/telegram-profile', { method: 'POST', headers })
    .then(response => {
      if (!response.ok) sync = null;
    })
    .catch(() => { sync = null; });
  return sync;
}
