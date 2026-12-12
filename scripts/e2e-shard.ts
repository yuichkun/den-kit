// Split the same files as test:e2e. Running by file count alone puts several long suites
// on one machine. These are rough relative costs from CI, only used for scheduling.
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';

const weights = new Map<string, number>([
  ['editor', 20],
  ['engine', 13],
  ['plugin-edit', 12],
  ['host-audio', 9],
  ['llm', 9],
  ['pod', 8],
  ['player', 8],
  ['inspector-focus', 5],
  ['parts', 5],
  ['sketch', 5],
  ['sound-assets', 5],
  ['workspace', 5],
  ['stacks', 4],
  ['stop-sound', 4],
  ['cable-ends', 3],
  ['canvas-timeouts', 3],
  ['codebox-errors', 3],
  ['desktop-ui', 3],
  ['narrow-window', 3],
  ['patch-selection', 3],
  ['plugin-look', 3],
  ['sketch-notes', 3],
  ['start-dismissal', 3],
]);

const match = /^(\d+)\/(\d+)$/.exec(process.argv[2]);
if (!match) throw new Error('Expected a shard such as 1/9');
const index = Number(match[1]) - 1;
const count = Number(match[2]);
const suffix = '.test.ts';
const files = readdirSync('test/e2e')
  .filter(file => file.endsWith(suffix))
  .sort()
  .map(file => ({ file, cost: weights.get(file.slice(0, -suffix.length)) ?? 1 }))
  .sort((a, b) => b.cost - a.cost);
if (index < 0 || index >= count || count > files.length) throw new Error('Invalid browser shard');

// Assign each file to the lightest shard, longest first. Sorting names above breaks
// ties consistently across runners. New tests always participate without a list update.
const shards = Array.from({ length: count }, () => ({ files: [] as string[], cost: 0 }));
for (const { file, cost } of files) {
  const shard = shards.reduce((a, b) => (a.cost <= b.cost ? a : b));
  shard.files.push(`test/e2e/${file}`);
  shard.cost += cost;
}
const selected = shards[index].files;
console.log('Browser tests:', selected.join(' '));
const result = spawnSync(process.execPath, ['--test', '--test-concurrency=1', ...selected], {
  stdio: 'inherit',
});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
