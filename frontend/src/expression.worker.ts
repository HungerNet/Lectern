import { type ExpressionAnswer, type ExpressionJob, runExpression } from './lib/expression.ts';

const answer = (answer: ExpressionAnswer) => self.postMessage(answer);

self.onmessage = ({ data }: MessageEvent<ExpressionJob>) => answer(runExpression(data));
answer('ready');
