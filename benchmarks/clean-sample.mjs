// Intentional clean control fixture with no bugs for offload_review false-positive testing.

export function clamp(value, min, max) {
  if (!Number.isFinite(value) || !Number.isFinite(min) || !Number.isFinite(max)) {
    throw new TypeError("clamp arguments must be finite numbers");
  }
  if (min > max) {
    throw new RangeError("min cannot exceed max");
  }
  return Math.min(max, Math.max(min, value));
}

export function chunkArray(items, size) {
  if (!Array.isArray(items)) {
    throw new TypeError("items must be an array");
  }
  if (!Number.isInteger(size) || size <= 0) {
    throw new RangeError("size must be a positive integer");
  }
  const chunks = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}
