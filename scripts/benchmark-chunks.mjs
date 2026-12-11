const FILE_SIZE = 64 * 1024 * 1024;
const ITERATIONS = 3;
const PREFETCH_DEPTH = 4;
const CHUNK_SIZES = [16, 32, 64, 128].map((size) => size * 1024);

const file = new Blob([new Uint8Array(FILE_SIZE)]);

async function sequential(chunkSize) {
  const started = performance.now();
  for (let offset = 0; offset < file.size; offset += chunkSize) {
    await file.slice(offset, Math.min(offset + chunkSize, file.size)).arrayBuffer();
  }
  return performance.now() - started;
}

async function prefetched(chunkSize) {
  const started = performance.now();
  let nextOffset = 0;
  const pending = [];
  const fill = () => {
    while (nextOffset < file.size && pending.length < PREFETCH_DEPTH) {
      const end = Math.min(nextOffset + chunkSize, file.size);
      pending.push(file.slice(nextOffset, end).arrayBuffer());
      nextOffset = end;
    }
  };
  fill();
  while (pending.length) {
    await pending.shift();
    fill();
  }
  return performance.now() - started;
}

const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
const rows = [];
for (const chunkSize of CHUNK_SIZES) {
  const sequentialRuns = [];
  const prefetchedRuns = [];
  for (let iteration = 0; iteration < ITERATIONS; iteration += 1) {
    sequentialRuns.push(await sequential(chunkSize));
    prefetchedRuns.push(await prefetched(chunkSize));
  }
  rows.push({
    chunkKiB: chunkSize / 1024,
    sequentialMs: median(sequentialRuns),
    prefetchedMs: median(prefetchedRuns),
    improvement: ((1 - median(prefetchedRuns) / median(sequentialRuns)) * 100).toFixed(1),
  });
}

console.log(`Local Blob read benchmark (${FILE_SIZE / 1024 / 1024} MiB, ${ITERATIONS} runs; not network throughput)`);
console.table(rows);
