export function canonicalJson(obj: object): string {
  return JSON.stringify(obj, Object.keys(obj).sort());
}
