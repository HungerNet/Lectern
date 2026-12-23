import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseCrash } from '../frontend/src/lib/crash.ts';
import { timeRange, toText } from '../frontend/src/lib/entry.ts';
import { ExpressionChecker, type ExpressionJob, runExpression } from '../frontend/src/lib/expression.ts';
import { compileQuery, filterEntries, findInTrace, summarize, validFilter } from '../frontend/src/lib/filter.ts';
import { groupFiles, isWrittenTo } from '../frontend/src/lib/groups.ts';
import { findProblems, toQuery } from '../frontend/src/lib/problems.ts';
import { countLines, hideEscapes, isBlock, isTooMuch, linesBetween, showEscapes, toRefs } from '../frontend/src/lib/lines.ts';
import { addRange, toggle, toggleGroup } from '../frontend/src/lib/selection.ts';
import { highlight, markPlayer, parseColors } from '../frontend/src/lib/text.ts';
import { EMPTY_FILTER, type Entry, type LogFile } from '../frontend/src/lib/types.ts';
import { readUrl, writeUrl } from '../frontend/src/lib/url.ts';

const entry = (line: number, message: string, rest: Partial<Entry> = {}): Entry => ({
  line,
  level: 'info',
  message,
  ...rest,
});

const entries = [
  entry(1, 'Steve joined the game', { event: 'join', player: 'Steve' }),
  entry(2, 'hi Steve', { event: 'chat', player: 'Alex' }),
  entry(3, 'hi Stevenson', { event: 'chat', player: 'Alex' }),
  entry(4, 'Could not save', { level: 'error', source: 'Shop', trace: ['java.sql.SQLException: Disk Full'] }),
];
const linesOf = (list: Entry[]) => list.map((item) => item.line);

test('filters like the backend', () => {
  const search = (filter: object) => linesOf(filterEntries(entries, { ...EMPTY_FILTER, ...filter }));

  assert.deepEqual(search({}), [1, 2, 3, 4]);
  assert.deepEqual(search({ query: 'disk full' }), [4]);
  assert.deepEqual(search({ query: 'SHOP' }), [4]);
  assert.deepEqual(search({ query: 'disk full', caseSensitive: true }), []);
  assert.deepEqual(search({ query: 'hi.*n$' }), []);
  assert.deepEqual(search({ query: 'hi.*n$', regex: true }), [3]);
  assert.deepEqual(search({ query: '(', regex: true }), []);
  assert.deepEqual(search({ player: 'Steve' }), [1, 2]);
  assert.deepEqual(search({ player: 'Steve', events: ['chat'] }), [2]);
  assert.deepEqual(search({ levels: ['error'] }), [4]);
  assert.equal(compileQuery({ ...EMPTY_FILTER, query: '(', regex: true }), undefined);
});

test('tries out expressions without waiting for slow ones', async () => {
  const jobs: ExpressionJob[] = [];
  let ended = 0;
  let isStuck = false;
  const startWorker = () => {
    const worker: Pick<Worker, 'postMessage' | 'terminate' | 'onmessage' | 'onerror'> = {
      onmessage: null,
      onerror: null,
      terminate: () => ended++,
      postMessage: (job: ExpressionJob) => {
        jobs.push(job);
        if (!isStuck) queueMicrotask(() => send(runExpression(job)));
      },
    };
    const send = (data: unknown) => worker.onmessage?.call(worker as Worker, { data } as MessageEvent);
    queueMicrotask(() => send('ready'));
    return worker;
  };
  let changed = () => {};
  const next = () => new Promise<void>((resolve) => (changed = resolve));
  const checker = new ExpressionChecker(startWorker, () => changed(), 20);
  const matching = () => linesOf(entries.filter((entry) => checker.matchOf(entry)));

  const [first, ...others] = entries;
  checker.check(/disk|steve/gi, others);
  assert.equal(checker.matchOf(others[0]), undefined);
  await next();
  assert.deepEqual(matching(), [2, 3, 4]);

  // Only what is new is looked at again.
  checker.check(/disk|steve/gi, entries);
  await next();
  assert.deepEqual(matching(), [1, 2, 3, 4]);
  assert.deepEqual(jobs[1].texts, [[first.message]]);
  checker.check(/disk|steve/gi, entries);
  assert.equal(jobs.length, 2);

  isStuck = true;
  checker.check(/(a+)+$/g, entries);
  await next();
  assert.equal(checker.isTooSlow, true);
  assert.equal(ended, 1);

  isStuck = false;
  checker.check(/hi/g, entries);
  await next();
  assert.equal(checker.isTooSlow, false);
  assert.deepEqual(matching(), [2, 3]);
  assert.deepEqual(linesOf(filterEntries(entries, { ...EMPTY_FILTER, query: 'x' }, (entry) => entry.line < 3)), [1, 2]);
});

test('ignores an expression that is not finished', () => {
  const filter = { ...EMPTY_FILTER, query: '(', regex: true, player: 'Steve' };
  assert.deepEqual(validFilter(filter), { ...filter, query: '' });
  assert.equal(validFilter({ ...filter, query: '(a)' }).query, '(a)');
});

test('summarizes a log', () => {
  assert.deepEqual(summarize(entries), {
    levels: { info: 3, error: 1 },
    events: { join: 1, chat: 2 },
    players: ['Alex', 'Steve'],
  });
});

test('reads ANSI and Minecraft colors', () => {
  const styles = (text: string) => parseColors(text).map(({ text, style }) => [text, style]);

  assert.deepEqual(styles('plain'), [['plain', {}]]);
  assert.deepEqual(styles('\x1b[1;31mred\x1b[0m ok'), [
    ['red', { bold: true, color: 'var(--lectern-dark-red)' }],
    [' ok', {}],
  ]);
  assert.deepEqual(styles('\x1b[38;2;255;0;16mx\x1b[38;5;196my\x1b[48;5;1mz'), [
    ['x', { color: '#ff0010' }],
    ['y', { color: '#ff0000' }],
    ['z', { color: '#ff0000' }],
  ]);
  assert.deepEqual(styles('§lbold§cred§x§1§2§3§a§b§chex§r!'), [
    ['bold', { bold: true }],
    ['red', { color: 'var(--lectern-red)' }],
    ['hex', { color: '#123abc' }],
    ['!', {}],
  ]);
});

test('highlights matches across colors', () => {
  const result = highlight(parseColors('ab§ccd§9ef'), /bcde/g);
  assert.deepEqual(
    result.map(({ text, highlighted }) => [text, highlighted]),
    [
      ['a', false],
      ['b', true],
      ['cd', true],
      ['e', true],
      ['f', false],
    ],
  );
  assert.equal(highlight(parseColors('aaa'), /x*/g).length, 1);
});

test('groups problems and names what caused them', () => {
  const trace = [
    'java.lang.IllegalStateException: outer',
    '\tat org.bukkit.plugin.X.y(X.java:1) ~[paper-1.21.4.jar:1.21.4-123]',
    '\tat com.shop.Shop.save(Shop.java:20) ~[ShopPlus-2.1.jar:?]',
    'Caused by: java.sql.SQLException: disk full',
  ];
  const problems = findProblems([
    entry(1, 'Took 12ms', { level: 'warn', source: 'Lag' }),
    entry(2, 'fine'),
    entry(3, 'Took 340ms', { level: 'warn', source: 'Lag' }),
    entry(5, 'Error in task 7', { level: 'error', trace }),
    entry(9, 'Could not pass event PlayerJoinEvent to Essentials v2.20', { level: 'error' }),
    entry(12, 'Tick failed', {
      level: 'error',
      source: 'MinecraftServer',
      trace: ['\tat TRANSFORMER/minecraft@1.20.1/net.A.b(A.java:1)', '\tat TRANSFORMER/create@0.5.1/com.C.d(C.java:1)'],
    }),
  ]);

  assert.deepEqual(
    problems.map(({ first, last, count, culprit, exception }) => [first.line, last.line, count, culprit, exception]),
    [
      [5, 5, 1, 'ShopPlus', 'SQLException: disk full'],
      [9, 9, 1, 'Essentials', null],
      [12, 12, 1, 'create', null],
      [1, 3, 2, 'Lag', null],
    ],
  );
});

test('reads crash reports', () => {
  const report = `---- Minecraft Crash Report ----
// Oops.

Time: 2026-12-01 10:11:12
Description: Ticking entity

java.lang.NullPointerException: Cannot invoke "x"
	at a.B.c(B.java:1)

-- Head --
Suspected Mods: Create (create), Version: 0.5.1, Farmer's Delight (farmersdelight)
-- System Details --
	Minecraft Version: 1.20.1
	Java Version: 17.0.9, Eclipse Adoptium`;

  assert.deepEqual(parseCrash(report.split('\n').map((line, index) => ({ line: index + 1, message: line }))), {
    description: 'Ticking entity',
    time: '2026-12-01 10:11:12',
    exception: 'java.lang.NullPointerException: Cannot invoke "x"',
    minecraft: '1.20.1',
    java: '17.0.9, Eclipse Adoptium',
    suspects: ['Create (create)', "Farmer's Delight (farmersdelight)"],
  });
  assert.equal(parseCrash([]).exception, null);
});

test('groups files by day', () => {
  const file = (name: string, kind: LogFile['kind'], date: string | null): LogFile => ({
    path: name,
    name,
    kind,
    date,
    index: 0,
    size: 1,
    modified: '2026-12-05T12:00:00Z',
  });

  assert.deepEqual(
    groupFiles([
      file('latest', 'latest', null),
      file('b2', 'archive', '2026-12-02'),
      file('d', 'debug', null),
      file('b1', 'archive', '2026-12-02'),
      file('x', 'archive', null),
    ]).map(({ key, files }) => [key, files.map(({ name }) => name)]),
    [
      ['current', ['latest']],
      ['2026-12-02', ['b2', 'b1']],
      ['2026-12-05', ['x']],
      ['debug', ['d']],
    ],
  );
});

test('knows which logs a running server may write to', () => {
  const now = Date.parse('2026-12-05T12:00:00Z');
  const inUse = (path: string, date: string | null, kind: LogFile['kind'] = 'archive') =>
    isWrittenTo({ path, name: path.replace(/^.*\//, ''), kind, date, index: 0, size: 1, modified: '' }, now);

  assert.equal(inUse('logs/latest.log', null, 'latest'), true);
  assert.equal(inUse('proxy.log.0', null, 'latest'), true);
  assert.equal(inUse('logs/debug.log', null, 'debug'), true);
  assert.equal(inUse('logs/chat.log', null), true);
  assert.equal(inUse('logs/chat-2026-12-04.log', '2026-12-04'), true);
  assert.equal(inUse('logs/2026-12-03-1.log', '2026-12-03'), false);
  assert.equal(inUse('logs/2026-12-05-1.log.gz', '2026-12-05'), false);
  assert.equal(inUse('proxy.log.1', null), false);
  assert.equal(inUse('crash-reports/crash-1.txt', null, 'crash'), false);
});

test('keeps the page state in the URL', () => {
  const state = {
    file: 'logs/2026-12-01-1.log.gz',
    line: 42,
    scope: 'all' as const,
    view: 'problems' as const,
    filter: { ...EMPTY_FILTER, query: 'a&b=c', regex: true, levels: ['error' as const], player: 'Steve' },
  };
  assert.deepEqual(readUrl(new URLSearchParams(writeUrl(state).toString())), state);
  assert.equal(writeUrl(readUrl(new URLSearchParams('line=-3&level=loud&event=chat,nope'))).toString(), 'event=chat');
});

test('finds every match with a pattern that was used before', () => {
  const pattern = compileQuery({ ...EMPTY_FILTER, query: 'shop' });
  const [first] = [entry(1, 'a shop', { trace: ['at Shop.open'] })];
  assert.equal(findInTrace(first, pattern), undefined);
  assert.equal(findInTrace({ ...first, message: 'oops' }, pattern), 'at Shop.open');
  assert.deepEqual(
    highlight([{ text: 'shop' }], pattern).map(({ highlighted }) => highlighted),
    [true],
  );
});

test('marks the player an entry is about', () => {
  assert.deepEqual(markPlayer([{ text: 'Steve joined' }], 'Steve'), [
    { text: 'Steve', player: true },
    { text: ' joined' },
  ]);
  assert.deepEqual(markPlayer([{ text: '<' }, { text: 'Steve', style: { bold: true } }], 'Steve'), [
    { text: '<' },
    { text: 'Steve', style: { bold: true }, player: true },
  ]);
  assert.deepEqual(markPlayer([{ text: 'Done' }], undefined), [{ text: 'Done' }]);
});

test('says when a log starts and ends', () => {
  const at = (line: number, time?: string) => entry(line, 'text', { time });
  assert.deepEqual(timeRange([at(1), at(2, '09:05:10'), at(3, '10:00:00'), at(4)]), { start: '09:05', end: '10:00' });
  assert.equal(timeRange([at(1)]), null);
});

test('copies an entry with its stack trace', () => {
  assert.equal(
    toText(entry(1, 'Oops', { time: '09:05:10', level: 'error', source: 'Shop', trace: ['\tat Shop.open'] })),
    '[09:05:10] [ERROR] [Shop] Oops\n\tat Shop.open',
  );
});

test('searches for a problem without the numbers in it', () => {
  const queries = findProblems([
    entry(1, 'Overloaded? Running 2050ms or 41 ticks behind', { level: 'warn' }),
    entry(2, 'Lost 3 of 4', { level: 'warn' }),
  ]).map(toQuery);
  assert.deepEqual(queries, ['Overloaded? Running', 'Lost 3 of 4']);
});

test('selects logs like files', () => {
  const list = ['a', 'b', 'c', 'd', 'e'];

  assert.deepEqual(toggle(['a'], 'b'), ['a', 'b']);
  assert.deepEqual(toggle(['a', 'b'], 'a'), ['b']);
  assert.deepEqual(addRange(['a'], list, 'b', 'd'), ['a', 'b', 'c', 'd']);
  assert.deepEqual(addRange(['c'], list, 'd', 'b'), ['c', 'b', 'd']);
  assert.deepEqual(addRange([], list, 'deleted', 'd'), ['d']);
  assert.deepEqual(addRange(['a'], list, 'a', 'deleted'), ['a']);
  assert.deepEqual(toggleGroup(['a', 'b'], ['b', 'c']), ['a', 'b', 'c']);
  assert.deepEqual(toggleGroup(['a', 'b', 'c'], ['b', 'c']), ['a']);
});

test('describes lines so that the backend can find and check them', () => {
  const entries = [
    { line: 4, time: '12:00:00', message: 'Oops', trace: ['java.lang.Error', '\tat a.b(C.java:1)'] },
    { line: 7, message: 'no time' },
    { line: 9, time: '12:00:02', message: 'later' },
  ];

  assert.deepEqual(toRefs(entries), [
    { line: 4, count: 3, text: '12:00:00 Oops\njava.lang.Error\n\tat a.b(C.java:1)' },
    { line: 7, count: 1, text: ' no time' },
    { line: 9, count: 1, text: '12:00:02 later' },
  ]);
  assert.equal(countLines(entries), 5);
  assert.equal(isBlock(entries.slice(0, 2)), true);
  assert.equal(isBlock(entries), false);
  assert.deepEqual(linesBetween(entries, 9, 5), [7, 9]);
  assert.equal(isTooMuch(entries), false);
  assert.equal(isTooMuch([{ line: 1, message: 'x'.repeat(2_000_000) }]), true);
});

test('shows the invisible start of color codes while editing', () => {
  const raw = '\x1b[31mred\x1b[0m';

  assert.equal(showEscapes(raw), '␛[31mred␛[0m');
  assert.equal(hideEscapes(showEscapes(raw), raw), raw);
  // A log that already has this character must keep it.
  assert.equal(hideEscapes(showEscapes('a ␛ b'), 'a ␛ b'), 'a ␛ b');
});
