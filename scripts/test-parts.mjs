// The parts of a run of test files that CI runs side by side (`npm test -- --half=others --part=1/3`).
import { statSync } from "node:fs";

/**
 * Part `index` (from 1) of `total` parts of `files`: the largest file first, each to the part with the least in it so
 * far. Every file is in exactly one part. The size stands for the time a file takes, so there is no list of times to
 * keep; Node's own `--test-shard` deals the files out by name, which put most of the slow ones into one part.
 */
export function partOf(files, index, total, sizeOf = (file) => statSync(file).size) {
  const parts = Array.from({ length: total }, () => ({ size: 0, files: [] }));
  const sized = files.map((file) => ({ file, size: sizeOf(file) })).sort((a, b) => b.size - a.size);
  for (const { file, size } of sized) {
    const least = parts.reduce((a, b) => (b.size < a.size ? b : a));
    least.size += size;
    least.files.push(file);
  }
  return parts[index - 1].files.sort();
}
