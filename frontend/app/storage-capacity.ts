export function storageCapacityNotice(used: bigint, quota: bigint) {
  if (used >= quota) return "Quota di archiviazione raggiunta.";
  if (used * 5n >= quota * 4n) return "Soglia dell’80% della quota raggiunta.";
  return "";
}
