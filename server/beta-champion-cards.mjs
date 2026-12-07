const cardsByTelegramId = new Map([
  ['336148116', '37_Beta_Champion_Monaco'],
  ['565701703', '38_Beta_Champion_Desert_Circuit'],
  ['416586825', '39_Beta_Champion_Yas_Marina'],
]);

export function getBetaChampionCard(userId) {
  return cardsByTelegramId.get(userId);
}
