/** Adds a value, or takes it out if it is there already. */
export const toggle = (selected: string[], value: string): string[] =>
  selected.includes(value) ? selected.filter((other) => other !== value) : [...selected, value];

/** Adds everything between two values of a list, in either direction and including both. */
export function addRange(selected: string[], list: string[], from: string, to: string): string[] {
  const end = list.indexOf(to);
  if (end < 0) return selected;
  // The start may be gone, such as after it was deleted.
  const start = list.includes(from) ? list.indexOf(from) : end;
  const range = list.slice(Math.min(start, end), Math.max(start, end) + 1);

  return [...new Set([...selected, ...range])];
}

/** Adds a group, or takes it out if all of it is selected already. */
export const toggleGroup = (selected: string[], group: string[]): string[] =>
  group.every((value) => selected.includes(value))
    ? selected.filter((value) => !group.includes(value))
    : [...new Set([...selected, ...group])];
