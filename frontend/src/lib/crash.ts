import type { Entry } from './types.ts';

export interface Crash {
  description: string | null;
  time: string | null;
  exception: string | null;
  minecraft: string | null;
  java: string | null;
  suspects: string[];
}

export const CRASH_SECTION = /^-- (.+) --$/;

export function parseCrash(entries: Entry[]): Crash {
  const lines = entries.map((entry) => entry.message);
  const find = (label: string) => {
    const pattern = new RegExp(`^\\s*${label}: (.+)$`);
    for (const line of lines) {
      const value = line.match(pattern)?.[1].trim();
      if (value) return value;
    }
    return null;
  };

  const description = lines.findIndex((line) => line.startsWith('Description: '));
  const exception = description < 0 ? undefined : lines.slice(description + 1).find((line) => line.trim() !== '');
  const suspects = find('Suspected Mods?');

  return {
    description: find('Description'),
    time: find('Time'),
    exception: exception && !CRASH_SECTION.test(exception) ? exception.trim() : null,
    minecraft: find('Minecraft Version'),
    java: find('Java Version'),
    // `Create (create), Version: 0.5.1` lists a mod followed by its version.
    suspects:
      !suspects || /^(?:none|unknown)$/i.test(suspects)
        ? []
        : suspects
            .split(/, (?!Version:)/)
            .map((name) => name.replace(/, Version:.*$/, '').trim())
            .filter(Boolean),
  };
}
