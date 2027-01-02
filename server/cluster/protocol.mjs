// server/cluster/protocol.mjs
// Versioned controller-worker protocol, allow-list, evidence labels & auth helpers.
import crypto from 'node:crypto';

export const PROTOCOL_VERSION = '1.0.0';

export const EVIDENCE_LABELS = Object.freeze({
  MEASURED: 'Measured',
  SIMULATED: 'Simulated',
  ESTIMATED: 'Estimated',
  CONFIGURED: 'Configured',
  UNAVAILABLE: 'Unavailable',
});

export const WORKLOAD_ALLOWLIST = Object.freeze([
  'parallel_sum',
  'matrix_multiply',
  'heat_stencil',
]);

export const EXECUTION_MODES = Object.freeze([
  'auto',
  'single',
  'distributed',
  'concurrent',
  'hybrid',
]);

export const DEFAULT_LIMITS = Object.freeze({
  parallel_sum: { minN: 1000, maxN: 200_000_000, defaultN: 10_000_000 },
  matrix_multiply: { minSize: 16, maxSize: 1024, defaultSize: 256 },
  heat_stencil: { minN: 100, maxN: 200_000, defaultN: 10_000, minIters: 1, maxIters: 2000, defaultIters: 200 },
  maxTimeoutMs: 300_000,
  defaultTimeoutMs: 60_000,
  heartbeatTimeoutMs: 15_000,
  heartbeatIntervalMs: 3_000,
});

export function generateToken(bytes = 24) {
  return crypto.randomBytes(bytes).toString('base64url');
}

export function hashToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

export function safeEqualHex(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function isValidWorkerId(id) {
  return typeof id === 'string' && /^wrk_[a-zA-Z0-9_-]{6,40}$/.test(id);
}

export function isValidHostnameOrIp(value) {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 253) return false;
  return /^[a-zA-Z0-9][a-zA-Z0-9._:-]*$/.test(trimmed);
}

export function extractBearerToken(req) {
  const auth = req.headers?.authorization;
  if (typeof auth === 'string' && auth.startsWith('Bearer ')) {
    return auth.slice(7).trim();
  }
  return null;
}

export function validateJobPayload(input = {}) {
  const workload = input.workload;
  if (!WORKLOAD_ALLOWLIST.includes(workload)) {
    return { ok: false, error: `Unsupported workload. Allowed: ${WORKLOAD_ALLOWLIST.join(', ')}` };
  }

  const mode = input.mode === undefined ? 'auto' : input.mode;
  if (!EXECUTION_MODES.includes(mode)) {
    return { ok: false, error: `Invalid mode. Allowed: ${EXECUTION_MODES.join(', ')}` };
  }

  const timeoutMs = input.timeoutMs === undefined
    ? DEFAULT_LIMITS.defaultTimeoutMs
    : Number(input.timeoutMs);
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > DEFAULT_LIMITS.maxTimeoutMs) {
    return { ok: false, error: `timeoutMs must be an integer between 1000 and ${DEFAULT_LIMITS.maxTimeoutMs}` };
  }

  const params = {};
  const raw = input.params && typeof input.params === 'object' ? input.params : input;

  if (workload === 'parallel_sum') {
    const n = raw.n === undefined ? DEFAULT_LIMITS.parallel_sum.defaultN : Number(raw.n);
    if (!Number.isInteger(n) || n < DEFAULT_LIMITS.parallel_sum.minN || n > DEFAULT_LIMITS.parallel_sum.maxN) {
      return {
        ok: false,
        error: `params.n must be an integer between ${DEFAULT_LIMITS.parallel_sum.minN} and ${DEFAULT_LIMITS.parallel_sum.maxN}`,
      };
    }
    params.n = n;
  } else if (workload === 'matrix_multiply') {
    const size = raw.size === undefined ? DEFAULT_LIMITS.matrix_multiply.defaultSize : Number(raw.size);
    if (!Number.isInteger(size) || size < DEFAULT_LIMITS.matrix_multiply.minSize || size > DEFAULT_LIMITS.matrix_multiply.maxSize) {
      return {
        ok: false,
        error: `params.size must be an integer between ${DEFAULT_LIMITS.matrix_multiply.minSize} and ${DEFAULT_LIMITS.matrix_multiply.maxSize}`,
      };
    }
    params.size = size;
  } else if (workload === 'heat_stencil') {
    const n = raw.n === undefined ? DEFAULT_LIMITS.heat_stencil.defaultN : Number(raw.n);
    const iters = raw.iters === undefined ? DEFAULT_LIMITS.heat_stencil.defaultIters : Number(raw.iters);
    if (!Number.isInteger(n) || n < DEFAULT_LIMITS.heat_stencil.minN || n > DEFAULT_LIMITS.heat_stencil.maxN) {
      return {
        ok: false,
        error: `params.n must be an integer between ${DEFAULT_LIMITS.heat_stencil.minN} and ${DEFAULT_LIMITS.heat_stencil.maxN}`,
      };
    }
    if (!Number.isInteger(iters) || iters < DEFAULT_LIMITS.heat_stencil.minIters || iters > DEFAULT_LIMITS.heat_stencil.maxIters) {
      return {
        ok: false,
        error: `params.iters must be an integer between ${DEFAULT_LIMITS.heat_stencil.minIters} and ${DEFAULT_LIMITS.heat_stencil.maxIters}`,
      };
    }
    params.n = n;
    params.iters = iters;
  }

  const requiresGpu = Boolean(input.requiresGpu);
  const preferredWorkers = Array.isArray(input.preferredWorkers)
    ? input.preferredWorkers.filter((id) => isValidWorkerId(id)).slice(0, 16)
    : [];

  return {
    ok: true,
    job: {
      workload,
      mode,
      params,
      timeoutMs,
      requiresGpu,
      preferredWorkers,
      label: typeof input.label === 'string' ? input.label.trim().slice(0, 80) : '',
    },
  };
}
