/** "1 service", "9 services". Pure, so view models and their tests use it without React. */
export function count(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}
