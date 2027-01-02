// server/cluster/registry.mjs
// Authenticated cluster registry with enrollment tokens, SHA-256 hashed credentials,
// heartbeats, online/offline staleness transitions, revocation, and audit logging.
import fs from 'node:fs';
import path from 'node:path';
import {
  PROTOCOL_VERSION,
  DEFAULT_LIMITS,
  generateToken,
  hashToken,
  safeEqualHex,
  isValidHostnameOrIp,
} from './protocol.mjs';

const MAX_AUDIT_EVENTS = 200;

export class ClusterRegistry {
  constructor({ statePath, heartbeatTimeoutMs = DEFAULT_LIMITS.heartbeatTimeoutMs } = {}) {
    this.statePath = statePath || null;
    this.heartbeatTimeoutMs = heartbeatTimeoutMs;
    this.workers = new Map();          // workerId -> public worker record + tokenHash
    this.enrollmentTokens = new Map(); // tokenHash -> { label, createdAt, expiresAt, usedCount, maxUses }
    this.auditLog = [];
    this._loadState();
  }

  _loadState() {
    if (!this.statePath || !fs.existsSync(this.statePath)) return;
    try {
      const raw = JSON.parse(fs.readFileSync(this.statePath, 'utf8'));
      for (const w of raw.workers || []) {
        // Restore workers as offline until they send a fresh heartbeat
        this.workers.set(w.id, { ...w, status: 'offline', activeJobs: 0 });
      }
      if (Array.isArray(raw.auditLog)) {
        this.auditLog = raw.auditLog.slice(-MAX_AUDIT_EVENTS);
      }
    } catch {
      // Ignore corrupt state file; start clean
    }
  }

  _saveState() {
    if (!this.statePath) return;
    try {
      fs.mkdirSync(path.dirname(this.statePath), { recursive: true });
      const data = {
        protocolVersion: PROTOCOL_VERSION,
        savedAt: new Date().toISOString(),
        workers: [...this.workers.values()],
        auditLog: this.auditLog.slice(-MAX_AUDIT_EVENTS),
      };
      fs.writeFileSync(this.statePath, JSON.stringify(data, null, 2), 'utf8');
    } catch {
      // Non-fatal persistence failure
    }
  }

  recordAudit(event, details = {}) {
    const entry = {
      timestamp: new Date().toISOString(),
      event,
      ...details,
    };
    this.auditLog.push(entry);
    if (this.auditLog.length > MAX_AUDIT_EVENTS) {
      this.auditLog = this.auditLog.slice(-MAX_AUDIT_EVENTS);
    }
    this._saveState();
    return entry;
  }

  createEnrollmentToken({ label = 'worker', ttlMs = 30 * 60_000, maxUses = 1 } = {}) {
    const plainToken = `gmem_${generateToken(20)}`;
    const tokenHash = hashToken(plainToken);
    const now = Date.now();
    this.enrollmentTokens.set(tokenHash, {
      label: String(label).slice(0, 60),
      createdAt: new Date(now).toISOString(),
      expiresAt: now + Math.max(60_000, Math.min(ttlMs, 24 * 3600_000)),
      usedCount: 0,
      maxUses: Math.max(1, Math.min(Number(maxUses) || 1, 50)),
    });
    this.recordAudit('enrollment_token_created', { label, maxUses });
    return {
      enrollmentToken: plainToken, // Returned once only; never persisted or logged
      expiresAt: new Date(now + Math.max(60_000, Math.min(ttlMs, 24 * 3600_000))).toISOString(),
      maxUses,
    };
  }

  registerWorker({ enrollmentToken, name, host, resources, agentVersion = PROTOCOL_VERSION }) {
    if (!enrollmentToken || typeof enrollmentToken !== 'string') {
      return { ok: false, status: 401, error: 'Missing enrollment token' };
    }
    const tokenHash = hashToken(enrollmentToken);
    const tokenRecord = this.enrollmentTokens.get(tokenHash);
    if (!tokenRecord) {
      this.recordAudit('worker_register_rejected', { reason: 'invalid_token' });
      return { ok: false, status: 401, error: 'Invalid enrollment token' };
    }
    if (Date.now() > tokenRecord.expiresAt) {
      this.enrollmentTokens.delete(tokenHash);
      this.recordAudit('worker_register_rejected', { reason: 'expired_token' });
      return { ok: false, status: 401, error: 'Enrollment token expired' };
    }
    if (tokenRecord.usedCount >= tokenRecord.maxUses) {
      this.recordAudit('worker_register_rejected', { reason: 'token_exhausted' });
      return { ok: false, status: 401, error: 'Enrollment token already used' };
    }

    const safeHost = host && isValidHostnameOrIp(host)
      ? host.trim()
      : (resources?.hostname && isValidHostnameOrIp(resources.hostname) ? resources.hostname : 'unknown-host');

    const workerId = `wrk_${generateToken(9).replace(/[^a-zA-Z0-9_-]/g, 'x')}`;
    const workerToken = `gwt_${generateToken(24)}`;
    const workerTokenHash = hashToken(workerToken);
    const nowIso = new Date().toISOString();

    const worker = {
      id: workerId,
      name: String(name || safeHost).trim().slice(0, 64),
      host: safeHost,
      protocolVersion: String(agentVersion).slice(0, 20),
      tokenHash: workerTokenHash,
      status: 'online',
      revoked: false,
      registeredAt: nowIso,
      lastHeartbeatAt: nowIso,
      lastHeartbeatMs: Date.now(),
      activeJobs: 0,
      completedJobs: 0,
      failedJobs: 0,
      resources: resources || null,
      rttMs: null,
    };

    tokenRecord.usedCount++;
    if (tokenRecord.usedCount >= tokenRecord.maxUses) {
      this.enrollmentTokens.delete(tokenHash);
    }

    this.workers.set(workerId, worker);
    this.recordAudit('worker_registered', {
      workerId,
      name: worker.name,
      host: worker.host,
      platform: resources?.platform || 'unknown',
      logicalCores: resources?.logicalCores || null,
    });
    this._saveState();

    return {
      ok: true,
      workerId,
      workerToken, // Returned once only; stored as SHA-256 hash
      protocolVersion: PROTOCOL_VERSION,
      heartbeatIntervalMs: DEFAULT_LIMITS.heartbeatIntervalMs,
      worker: this._toPublic(worker),
    };
  }

  authenticateWorker(workerId, bearerToken) {
    const worker = this.workers.get(workerId);
    if (!worker || worker.revoked) return null;
    if (!bearerToken) return null;
    const candidateHash = hashToken(bearerToken);
    if (!safeEqualHex(worker.tokenHash, candidateHash)) return null;
    return worker;
  }

  recordHeartbeat(workerId, { resources, activeJobs, rttMs } = {}) {
    const worker = this.workers.get(workerId);
    if (!worker || worker.revoked) return { ok: false, error: 'Worker not found or revoked' };

    const now = Date.now();
    worker.status = 'online';
    worker.lastHeartbeatMs = now;
    worker.lastHeartbeatAt = new Date(now).toISOString();
    if (resources && typeof resources === 'object') {
      worker.resources = resources;
    }
    if (Number.isInteger(activeJobs) && activeJobs >= 0) {
      worker.activeJobs = activeJobs;
    }
    if (typeof rttMs === 'number' && Number.isFinite(rttMs) && rttMs >= 0) {
      worker.rttMs = Number(rttMs.toFixed(2));
    }
    return { ok: true, worker: this._toPublic(worker) };
  }

  revokeWorker(workerId) {
    const worker = this.workers.get(workerId);
    if (!worker) return { ok: false, error: 'Worker not found' };
    worker.revoked = true;
    worker.status = 'revoked';
    worker.activeJobs = 0;
    this.recordAudit('worker_revoked', { workerId, name: worker.name });
    this._saveState();
    return { ok: true, worker: this._toPublic(worker) };
  }

  refreshStatuses() {
    const now = Date.now();
    for (const worker of this.workers.values()) {
      if (worker.revoked) {
        worker.status = 'revoked';
        continue;
      }
      const age = now - (worker.lastHeartbeatMs || 0);
      if (worker.status === 'online' && age > this.heartbeatTimeoutMs) {
        worker.status = 'offline';
        worker.activeJobs = 0;
        this.recordAudit('worker_offline', { workerId: worker.id, silenceMs: age });
      }
    }
  }

  listWorkers({ includeRevoked = false } = {}) {
    this.refreshStatuses();
    const list = [];
    for (const worker of this.workers.values()) {
      if (!includeRevoked && worker.revoked) continue;
      list.push(this._toPublic(worker));
    }
    return list;
  }

  getOnlineWorkers() {
    return this.listWorkers().filter((w) => w.status === 'online');
  }

  getWorker(workerId) {
    this.refreshStatuses();
    const worker = this.workers.get(workerId);
    return worker ? this._toPublic(worker) : null;
  }

  incrementWorkerStat(workerId, field) {
    const worker = this.workers.get(workerId);
    if (!worker) return;
    if (field === 'completedJobs') worker.completedJobs++;
    if (field === 'failedJobs') worker.failedJobs++;
    this._saveState();
  }

  getAuditLog(limit = 50) {
    return this.auditLog.slice(-Math.min(Math.max(1, limit), MAX_AUDIT_EVENTS)).reverse();
  }

  _toPublic(worker) {
    const { tokenHash, ...pub } = worker;
    return pub;
  }
}
