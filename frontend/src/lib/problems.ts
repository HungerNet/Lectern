import type { Entry } from './types.ts';

export interface Problem {
  key: string;
  level: 'error' | 'warn';
  message: string;
  /** The exception that caused the problem, without its package. */
  exception: string | null;
  /** The plugin or mod that most likely caused it. */
  culprit: string | null;
  count: number;
  first: Entry;
  last: Entry;
}

const EXCEPTION = /^(?:Caused by: )?(?:[\w$]+\.)+([\w$]+(?:Exception|Error|Throwable|Failure))\b(?:: (.*))?/;
/** `~[Essentials-2.20.1.jar:?]`, which Paper appends to each line of a stack trace. */
const JAR_FRAME = /[[/ ]([\w+. -]+?)\.jar(?:[:/\]!])/;
/** `TRANSFORMER/create@0.5.1/com.simibubi...`, which Forge and NeoForge put in front of it. */
const MOD_FRAME = /TRANSFORMER\/([\w-]+)@/;
const NAMED_IN_MESSAGE = [
  /Could not pass event \S+ to (\S+)/,
  /(?:Error|Exception) occurred while (?:enabling|disabling|loading) (\S+)/,
  /(?:Could not|Failed to) (?:load|enable) (?:plugin )?'?(?:plugins[/\\])?([^'\s]+?)\.jar/,
  /(?:Task #\d+ for|Plugin) (\S+) v\S+ generated an exception/,
];
/** Part of the server or a common library, so not worth blaming. */
const NOT_A_CULPRIT =
  /^(?:paper|purpur|spigot|craftbukkit|folia|pufferfish|leaf|server|minecraft|mojang|velocity|bungeecord|waterfall|fabric-loader|fabric-server|forge|neoforge|fmlcore|modlauncher|brigadier|adventure|netty|guava|gson|log4j|slf4j|hikaricp|mysql|mariadb|sqlite|datafixerupper|authlib|fastutil|joml|commons|kotlin|java|jdk|rt)\b/i;
const SERVER_LOGGERS =
  /^(?:MinecraftServer|DedicatedServer|minecraft|Minecraft|STDERR|STDOUT|.*(?:Impl|Handler|Listener|Manager))$/;

const withoutVersion = (jar: string) => jar.trim().replace(/[-_ ]v?\d[\w.+-]*$/i, '') || jar;

function findCulprit(entry: Entry): string | null {
  for (const pattern of NAMED_IN_MESSAGE) {
    const name = entry.message.match(pattern)?.[1];
    if (name) return withoutVersion(name);
  }
  if (entry.source && !SERVER_LOGGERS.test(entry.source) && !NOT_A_CULPRIT.test(entry.source)) return entry.source;

  for (const line of entry.trace ?? []) {
    const mod = line.match(MOD_FRAME)?.[1];
    const name = mod ?? (/^\s*at /.test(line) ? line.match(JAR_FRAME)?.[1] : undefined);
    if (name && !NOT_A_CULPRIT.test(name)) return withoutVersion(name);
  }

  return entry.source && !SERVER_LOGGERS.test(entry.source) ? entry.source : null;
}

/** The last cause in a stack trace is the original one. */
function findException(entry: Entry): string | null {
  const causes = [entry.message, ...(entry.trace ?? [])].filter((line) => EXCEPTION.test(line));
  const match = causes.at(-1)?.match(EXCEPTION);

  return match ? [match[1], match[2]].filter(Boolean).join(': ') : null;
}

/** Replaces what usually differs between two reports of the same problem. */
const normalize = (text: string) =>
  text
    .replace(/[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/gi, '#')
    .replace(/@[0-9a-f]{4,}\b/gi, '@#')
    .replace(/-?\d+(?:[.,:]\d+)*/g, '#');

/** What to search for to find every time a problem happened: its longest part that stays the same. */
export function toQuery({ message }: Problem): string {
  const parts = normalize(message)
    .split('#')
    .map((part) => part.trim());
  const longest = parts.reduce((longest, part) => (part.length > longest.length ? part : longest));

  return (longest.length >= 8 ? longest : message).slice(0, 200);
}

export function findProblems(entries: Entry[]): Problem[] {
  const problems = new Map<string, Problem>();

  for (const entry of entries) {
    if (entry.level !== 'error' && entry.level !== 'warn') continue;
    if (!entry.message.trim() && !entry.trace?.length) continue;

    const exception = findException(entry);
    const key = [entry.level, entry.source, normalize(entry.message), normalize(exception ?? '')].join('\n');
    const known = problems.get(key);

    if (known) {
      known.count++;
      known.last = entry;
    } else {
      problems.set(key, {
        key,
        level: entry.level,
        message: entry.message.trim() || exception || entry.trace?.[0] || '',
        exception,
        culprit: findCulprit(entry),
        count: 1,
        first: entry,
        last: entry,
      });
    }
  }

  return [...problems.values()].sort(
    (a, b) =>
      Number(b.level === 'error') - Number(a.level === 'error') || b.count - a.count || a.first.line - b.first.line,
  );
}
