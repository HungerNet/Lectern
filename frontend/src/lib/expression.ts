import type { Entry } from './types.ts';

/** How long an expression may take, which is far more than reasonable ones need for a whole log. */
const TIME_LIMIT = 5_000;

export interface ExpressionJob {
  source: string;
  flags: string;
  /** The texts of each entry. */
  texts: string[][];
}

/**
 * Tells which entries match. Finds every match like the page does to mark them, so an expression that
 * finishes here cannot hang the page either.
 */
export function runExpression({ source, flags, texts }: ExpressionJob): boolean[] {
  const pattern = new RegExp(source, flags);

  return texts.map((texts) => {
    let matches = false;
    for (const text of texts) {
      for (const _ of text.matchAll(pattern)) matches = true;
    }
    return matches;
  });
}

/** What the worker answers with, after it said once that it is ready. */
export type ExpressionAnswer = 'ready' | boolean[];

type ExpressionWorker = Pick<Worker, 'postMessage' | 'terminate' | 'onmessage' | 'onerror'>;

/** Tries out expressions away from the page, because some would take forever on some texts. */
export class ExpressionChecker {
  private readonly startWorker: () => ExpressionWorker;
  private readonly onChange: () => void;
  private readonly timeLimit: number;
  private worker: ExpressionWorker | null = null;
  private ready = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private pattern = '';
  private running: { entries: Entry[]; job: ExpressionJob } | null = null;
  private matches = new WeakMap<Entry, boolean>();
  /** Whether the current expression did not finish in time. */
  isTooSlow = false;

  constructor(startWorker: () => ExpressionWorker, onChange: () => void, timeLimit = TIME_LIMIT) {
    this.startWorker = startWorker;
    this.onChange = onChange;
    this.timeLimit = timeLimit;
  }

  /** Whether an entry matches the current expression, or `undefined` while that is not known. */
  matchOf(entry: Entry): boolean | undefined {
    return this.matches.get(entry);
  }

  /** Looks at the entries that are new, and calls `onChange` once it is done. */
  check(pattern: RegExp, entries: Entry[]): void {
    if (this.pattern !== `${pattern}`) {
      this.stop();
      this.pattern = `${pattern}`;
    }
    if (this.isTooSlow || this.running) return;

    const unknown = entries.filter((entry) => !this.matches.has(entry));
    if (unknown.length === 0) return;

    const { source, flags } = pattern;
    const texts = unknown.map(({ message, source, trace }) => [message, ...(source ? [source] : []), ...(trace ?? [])]);
    this.running = { entries: unknown, job: { source, flags, texts } };
    if (this.worker) this.run();
    else this.start();
  }

  /** Forgets the expression and ends what still runs. */
  stop(): void {
    if (this.running) this.endWorker();
    this.running = null;
    this.pattern = '';
    this.matches = new WeakMap();
    this.isTooSlow = false;
  }

  dispose(): void {
    this.stop();
    this.endWorker();
  }

  private start(): void {
    const worker = this.startWorker();
    this.worker = worker;
    worker.onmessage = ({ data }: MessageEvent<ExpressionAnswer>) => {
      // The time that it takes to load says nothing about the expression.
      if (data === 'ready') {
        this.ready = true;
        this.run();
      } else {
        this.finish(data);
      }
    };
    worker.onerror = () => this.fail();
  }

  private run(): void {
    if (!this.running || !this.ready) return;
    this.timer = setTimeout(() => this.fail(), this.timeLimit);
    this.worker?.postMessage(this.running.job);
  }

  private finish(matches: boolean[]): void {
    clearTimeout(this.timer);
    this.running?.entries.forEach((entry, index) => this.matches.set(entry, matches[index]));
    this.running = null;
    this.onChange();
  }

  private fail(): void {
    this.endWorker();
    this.running = null;
    this.isTooSlow = true;
    this.onChange();
  }

  private endWorker(): void {
    clearTimeout(this.timer);
    this.worker?.terminate();
    this.worker = null;
    this.ready = false;
  }
}
