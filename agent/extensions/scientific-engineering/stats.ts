import { fail } from './contract.ts';
import type { Config } from './contract.ts';

function binomialTail(successes: number, count: number): number {
  let p = 2 ** -count, sum = successes === 0 ? p : 0;
  for (let k = 1; k <= count; k++) { p *= (count - k + 1) / k; if (k >= successes) sum += p; }
  return Math.min(1, sum);
}
export function geometric(values: number[]): number { return Math.exp(values.reduce((a, n) => a + Math.log(n), 0) / values.length); }
export function compare(control: number[], candidate: number[], config: Config, direction: 'lower' | 'higher') {
  if (control.length !== config.repetitions || candidate.length !== config.repetitions || [...control, ...candidate].some(n => !Number.isFinite(n) || n <= 0)) fail('Benchmark must return the complete, finite, positive sample set.');
  const ratios = control.map((n, i) => direction === 'lower' ? n / candidate[i] : candidate[i] / n);
  const improvements = control.map((n, i) => direction === 'lower' ? 1 - candidate[i] / n : candidate[i] / n - 1);
  if (ratios.some(n => !Number.isFinite(n) || n <= 0) || improvements.some(n => !Number.isFinite(n))) fail('Metric ratios exceed finite numeric range. Normalize the metric in a new plan.');
  const wins = improvements.filter(n => n > config.minImprovement).length;
  const pValue = binomialTail(wins, control.length);
  const alpha = (1 - config.confidence) / config.maxExperiments;
  const ratio = geometric(ratios);
  const improvement = direction === 'lower' ? 1 - 1 / ratio : ratio - 1;
  const status = pValue <= alpha && improvement >= config.minImprovement ? 'keep' : binomialTail(control.length - wins, control.length) <= alpha ? 'discard' : 'inconclusive';
  return { status, improvement, pValue, alpha, metric: geometric(candidate) } as const;
}
