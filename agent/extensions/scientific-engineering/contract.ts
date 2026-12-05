import path from 'node:path';

export const UPSTREAM = {
  url: 'https://github.com/CHSZLab/AgenticAlgorithmEngineering.git',
  revision: '70b047997040d2f3a1dac1a10c391ac853593444',
};
export const DEFAULTS = {
  upstreamRevision: UPSTREAM.revision,
  maxExperiments: 10, tokenBudget: 200000, runtimeMs: 1800000,
  commandTimeoutMs: 60000, minImprovement: 0.02, repetitions: 9,
  warmups: 1, confidence: 0.95, diminishingReturns: 3,
  commitAccepted: false, negativeMemory: true,
  models: { architecture: 'GPT-6.2 Sol', routine: 'DeepSeek V4.1 Flash', review: 'GPT-6.2 Astra' },
  adapters: { verification: [] as string[], memory: [] as string[], telemetry: false },
};
export type Config = typeof DEFAULTS;
export type Command = string[];
export interface Plan {
  objective: string;
  kind: 'optimization' | 'algorithm' | 'performance' | 'quality' | 'experiment';
  constraints: string[];
  scope: string[];
  protectedFiles: string[];
  correctness: Command[];
  benchmark: Command;
  profile: Command;
  metric: { name: string; direction: 'lower' | 'higher'; target?: number };
  config?: Partial<Omit<Config, 'models' | 'adapters'>> & { models?: Partial<Config['models']>; adapters?: Partial<Config['adapters']> };
  environment?: Record<string, string>;
}
export interface Hypothesis { hypothesis: string; prediction: string; expectedImprovement: number; evidence: string }
export interface Result extends Partial<Hypothesis> {
  exp: number; status: 'baseline' | 'keep' | 'discard' | 'inconclusive';
  reason: string; metric?: number; control?: number[]; candidate?: number[];
  improvement?: number; pValue?: number; commit?: string; tree?: string; patch?: string;
  reflection: string;
}
export interface State {
  version: 1; id: string; repo: string; sourceHead: string; sourceDirty: boolean;
  dir: string; candidate: string; control: string; upstream: { path: string; revision: string };
  plan: Plan; config: Config; environment: Record<string, string>; protectedDigest: string; bestTree: string; bestCommit: string;
  phase: 'created' | 'baselining' | 'baselined' | 'profiling' | 'ready' | 'review' | 'proposed' | 'evaluating' | 'needs_recovery' | 'finished';
  startedAt: number; tokensUsed: number; usageKnown: boolean; completedUsage: string[];
  baseline?: number; bestMetric?: number; hypothesis?: Hypothesis; results: Result[];
  stopReason?: string; profileLog?: string; lastError?: string; pending?: Result;
  gitDirs?: { candidate: string; control: string }; evaluationTree?: string;
}

export function fail(message: string): never { throw new Error(message); }
export const plain = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
export const nonempty = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0;
export function command(v: unknown): asserts v is Command {
  if (!Array.isArray(v) || !v.length || !v.every(nonempty)) fail('Commands must be nonempty argv arrays.');
}
export function keys(value: Record<string, unknown>, allowed: string[], label: string) {
  for (const key of Object.keys(value)) if (!allowed.includes(key)) fail('Unknown ' + label + ' field: ' + key);
}
export function configure(input: unknown = {}): Config {
  if (!plain(input)) fail('Configuration must be an object.');
  const { $schema, ...options } = input;
  if ($schema !== undefined && typeof $schema !== 'string') fail('$schema must be a string.');
  keys(options, Object.keys(DEFAULTS), 'configuration');
  if (options.upstreamRevision !== undefined && (typeof options.upstreamRevision !== 'string' || !/^[a-f0-9]{40}$/.test(options.upstreamRevision))) fail('upstreamRevision must be a full Git commit id.');
  for (const field of ['models', 'adapters']) if (options[field] !== undefined && !plain(options[field])) fail(field + ' must be an object.');
  const config = { ...DEFAULTS, ...options, models: { ...DEFAULTS.models, ...(options.models as object) }, adapters: { ...DEFAULTS.adapters, ...(options.adapters as object) } } as Config;
  for (const key of ['maxExperiments', 'tokenBudget', 'runtimeMs', 'commandTimeoutMs', 'repetitions', 'diminishingReturns'] as const) {
    if (!Number.isSafeInteger(config[key]) || config[key] <= 0) fail(key + ' must be a positive safe integer.');
  }
  if (config.commandTimeoutMs > 2147483647) fail('commandTimeoutMs exceeds the platform timer limit.');
  if (config.maxExperiments > 1000 || config.repetitions > 1000) fail('Experiment and repetition limits cannot exceed 1000.');
  if (!Number.isSafeInteger(config.warmups) || config.warmups < 0 || config.warmups > 1000) fail('warmups must be an integer from 0 to 1000.');
  if (!Number.isFinite(config.minImprovement) || config.minImprovement < 0 || config.minImprovement >= 1) fail('minImprovement must be in [0, 1).');
  if (!Number.isFinite(config.confidence) || config.confidence <= 0.5 || config.confidence >= 1) fail('confidence must be in (0.5, 1).');
  if (2 ** -config.repetitions > (1 - config.confidence) / config.maxExperiments) fail('Too few repetitions for confidence and experiment limit (Bonferroni correction).');
  for (const key of ['commitAccepted', 'negativeMemory'] as const) if (typeof config[key] !== 'boolean') fail(key + ' must be boolean.');
  keys(config.models, Object.keys(DEFAULTS.models), 'model');
  for (const value of Object.values(config.models)) if (!nonempty(value) || !/[a-z0-9]/i.test(value)) fail('Model preferences must contain a catalog name or reference.');
  keys(config.adapters, Object.keys(DEFAULTS.adapters), 'adapter');
  for (const key of ['verification', 'memory'] as const) if (!Array.isArray(config.adapters[key]) || !config.adapters[key].every(nonempty)) fail('adapters.' + key + ' must be an argv array or [].');
  if (typeof config.adapters.telemetry !== 'boolean') fail('adapters.telemetry must be boolean.');
  return config;
}
export function relativeFile(p: unknown): asserts p is string {
  if (!nonempty(p) || path.isAbsolute(p) || p.includes('\\') || p.split('/').some(x => !x || ['.', '..', '.git'].includes(x)) || /[\x00-\x1f]/.test(p)) fail('Use repository-relative file paths without traversal or .git.');
}
export function validatePlan(value: unknown): Plan {
  if (!plain(value)) fail('Plan must be an object.');
  keys(value, ['objective', 'kind', 'constraints', 'scope', 'protectedFiles', 'correctness', 'benchmark', 'profile', 'metric', 'config', 'environment', '$schema'], 'plan');
  if (!nonempty(value.objective) || !['optimization', 'algorithm', 'performance', 'quality', 'experiment'].includes(String(value.kind))) fail('Define an objective and an eligible scientific task kind.');
  for (const field of ['constraints', 'scope', 'protectedFiles']) if (!Array.isArray(value[field]) || !(value[field] as unknown[]).length || !(value[field] as unknown[]).every(nonempty)) fail(field + ' must be a nonempty string array.');
  for (const p of [...value.scope as string[], ...value.protectedFiles as string[]]) relativeFile(p);
  if (new Set(value.scope as string[]).size !== (value.scope as string[]).length) fail('Scope paths must be unique.');
  if ((value.scope as string[]).some(p => (value.protectedFiles as string[]).includes(p))) fail('Scope cannot include a protected evaluator file.');
  if (!Array.isArray(value.correctness) || !value.correctness.length) fail('At least one correctness command is required.');
  value.correctness.forEach(command); command(value.benchmark); command(value.profile);
  if (!plain(value.metric)) fail('Define the metric.');
  keys(value.metric, ['name', 'direction', 'target'], 'metric');
  if (!nonempty(value.metric.name) || !['lower', 'higher'].includes(String(value.metric.direction))) fail('Define the metric name and direction.');
  if (value.metric.target !== undefined && (typeof value.metric.target !== 'number' || !Number.isFinite(value.metric.target) || value.metric.target <= 0)) fail('Metric target must be positive and finite.');
  if (value.config !== undefined && !plain(value.config)) fail('Plan configuration must be an object.');
  if (value.environment !== undefined && (!plain(value.environment) || !Object.entries(value.environment).every(([k, v]) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(k) && typeof v === 'string'))) fail('Environment must map variable names to string values.');
  return value as unknown as Plan;
}
