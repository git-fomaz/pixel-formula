import { useState, useMemo, useEffect } from 'react';
import { PF_CARDS } from '../data/cards';

import { fetchCardWallet } from '../lib/cardTokens';

type Rarity = (typeof PF_CARDS)[number]['rarity'] | 'all';

function loadOwned(): Set<string> {
  const ids = new Set<string>();
  try {
    const raw = localStorage.getItem('pf:rewards:v1');
    if (!raw) return ids;
    const db = JSON.parse(raw);
    if (db.version !== 1 || !db.awards) return ids;
    for (const a of Object.values(db.awards) as any[]) {
      if (a && a.cardId && a.demo !== true) ids.add(a.cardId);
    }
    return ids;
  } catch {
    return ids;
  }
}

const rarityColor: Record<string, string> = {
  Basic: '#8e8e93',
  Rare: '#ffd60a',
  Unique: '#bf5af2',
  Masterpiece: '#ff9f0a',
  Legendary: '#ffd700',
};

export default function Collection() {
  const [rarity, setRarity] = useState<Rarity>('all');
  const [detail, setDetail] = useState<(typeof PF_CARDS)[0] | null>(null);
  const [bonusCardId, setBonusCardId] = useState<string | null>(null);
  const [bonusReason, setBonusReason] = useState<string | null>(null);

  const [tokenCards, setTokenCards] = useState<string[]>([]);
  useEffect(() => {
    fetchCardWallet().then(wallet => setTokenCards(wallet.cardIds)).catch(() => {});
  }, []);

  const owned = useMemo(() => {
    const ids = loadOwned();
    tokenCards.forEach(id => ids.add(id));
    if (bonusCardId) ids.add(bonusCardId);
    return ids;
  }, [bonusCardId, tokenCards]);

  useEffect(() => {
    try {
      const tg = (window as any).Telegram?.WebApp;
      const userId = tg?.initDataUnsafe?.user?.id;
      if (!userId) return;
      fetch(`/api/award?userId=${userId}`)
        .then(r => r.ok ? r.json() : null)
        .then(data => {
          if (data?.cardId) {
            setBonusCardId(data.cardId);
            setBonusReason(data.reason || 'За первый прогноз');
          }
        })
        .catch(() => {});
    } catch {}
  }, []);

  const filtered = PF_CARDS.filter(c => {
    if (!owned.has(c.id)) return false;
    if (rarity !== 'all' && c.rarity !== rarity) return false;
    return true;
  });

  const ownedCount = PF_CARDS.filter(card => owned.has(card.id)).length;

  return (
    <div className="pixel-page">
      <h2>Коллекция</h2>
      <p className="muted">Только полученные карточки</p>

      <div className="ios-card">
        <select value={rarity} onChange={e => setRarity(e.target.value as Rarity)}>
          <option value="all">Все редкости</option>
          <option>Basic</option>
          <option>Rare</option>
          <option>Unique</option>
          <option>Masterpiece</option>
          <option>Legendary</option>
        </select>
        <p style={{ color: 'var(--ferrari)', marginTop: 12, marginBottom: 0, fontWeight: 600 }}>
          Получено: {ownedCount}
        </p>
      </div>

      {filtered.length === 0 && <p className="muted">{rarity === 'all' ? 'Пока нет полученных карточек.' : 'Нет полученных карточек этой редкости.'}</p>}

      <div className="card-grid">
        {filtered.map(card => (
          <button key={card.id} onClick={() => setDetail(card)} className="card-item" style={{ borderColor: rarityColor[card.rarity], cursor: 'pointer', textAlign: 'left', color: 'inherit', padding: 0 }}>
            <img src={card.image} alt={card.name} />
            <div className="meta">
              <div style={{ fontWeight: 600 }}>{card.name}</div>
              <div style={{ color: rarityColor[card.rarity], fontSize: 12 }}>{card.rarity}</div>
            </div>
          </button>
        ))}
      </div>

      {detail && (
        <div style={{
          position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.6)', display: 'grid', placeItems: 'center', zIndex: 200,
          backdropFilter: 'blur(8px)',
        }} onClick={() => setDetail(null)}>
          <div className="ios-card" style={{ width: 'min(92vw, 400px)', maxHeight: '85dvh', overflow: 'auto' }} onClick={e => e.stopPropagation()}>
            <img src={detail.image} alt={detail.name} style={{ width: '100%', borderRadius: 12, display: 'block' }} />
            <h2 style={{ margin: '16px 0 4px' }}>{detail.name}</h2>
            <p style={{ color: rarityColor[detail.rarity], margin: 0 }}>{detail.rarity}</p>
            {detail.id === '25_YOU_Legendary_Beta' && (
              <p style={{ marginTop: 12, fontSize: 15, lineHeight: 1.4 }}>
                Лимитированная карта бета-тестеров приложения
              </p>
            )}
            {bonusCardId && detail.id === bonusCardId && bonusReason && (
              <p style={{ marginTop: 12, fontSize: 15, lineHeight: 1.4 }}>
                {bonusReason}
              </p>
            )}
            <button onClick={() => setDetail(null)} className="ios-btn secondary" style={{ marginTop: 12 }}>Закрыть</button>
          </div>
        </div>
      )}
    </div>
  );
}
