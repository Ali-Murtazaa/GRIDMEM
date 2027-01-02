// server/cluster/dsm_runtime.mjs
// Phase 5: Explicit Distributed Shared Memory (DSM) Object/Page Runtime.
// Separate from the educational C++ DSM/MSI simulator (cpp/src/dsm_prototype.cpp).
//
// Provides explicit object IDs, directory metadata (owner, version, MSI state, sharers),
// explicit Read/Write/Invalidate operations, and lease-based locks over HTTP/TLS.
// NOTE: This is an explicit object/page API — NOT transparent OS page-fault shared RAM.
import { performance } from 'node:perf_hooks';
import fs from 'node:fs';
import path from 'node:path';

export class DsmObjectRuntime {
  constructor({ statePath = null } = {}) {
    this.statePath = statePath;
    this.objects = new Map(); // objectId -> { id, value, version, owner, state, sharers, lock, history, updatedAt }
    this._loadState();
  }

  _loadState() {
    if (!this.statePath || !fs.existsSync(this.statePath)) return;
    try {
      const raw = JSON.parse(fs.readFileSync(this.statePath, 'utf8'));
      for (const obj of raw.objects || []) {
        if (obj && this._isValidId(obj.id)) {
          this.objects.set(obj.id, { ...obj, lock: null }); // drop stale locks on restart
        }
      }
    } catch {
      // Ignore corrupt state file; start clean
    }
  }

  _saveState() {
    if (!this.statePath) return;
    try {
      fs.mkdirSync(path.dirname(this.statePath), { recursive: true });
      fs.writeFileSync(this.statePath, JSON.stringify({
        savedAt: new Date().toISOString(),
        objects: [...this.objects.values()].map((o) => ({
          id: o.id,
          value: o.value,
          version: o.version,
          owner: o.owner,
          state: o.state,
          sharers: o.sharers,
          invalidatedCount: o.invalidatedCount,
          updatedAt: o.updatedAt,
          lastOp: o.lastOp,
        })),
      }, null, 2), 'utf8');
    } catch {
      // non-fatal
    }
  }

  _isValidId(id) {
    return typeof id === 'string' && /^[a-zA-Z0-9._-]{1,64}$/.test(id);
  }

  _cleanExpiredLock(obj) {
    if (obj.lock && Date.now() > obj.lock.expiresAtMs) {
      obj.lock = null;
    }
  }

  createOrGet(objectId, initialValue = null, actor = 'controller') {
    if (!this._isValidId(objectId)) {
      return { ok: false, error: 'Invalid objectId (allowed: a-z, A-Z, 0-9, . _ -, max 64)' };
    }
    if (!this.objects.has(objectId)) {
      const nowIso = new Date().toISOString();
      this.objects.set(objectId, {
        id: objectId,
        value: initialValue,
        version: 1,
        owner: actor,
        state: 'S', // Directory MSI state: M (Modified) | S (Shared) | I (Invalid)
        sharers: [actor],
        lock: null,
        invalidatedCount: 0,
        updatedAt: nowIso,
        lastOp: { op: 'INIT', actor, at: nowIso, durationMs: 0 },
      });
      this._saveState();
    }
    return { ok: true, object: this._public(this.objects.get(objectId)) };
  }

  read(objectId, actor = 'controller') {
    const t0 = performance.now();
    const obj = this.objects.get(objectId);
    if (!obj) return { ok: false, status: 404, error: `DSM object '${objectId}' not found` };
    this._cleanExpiredLock(obj);

    const wasRemote = obj.owner !== actor && !obj.sharers.includes(actor);
    if (obj.state === 'M' && obj.owner !== actor) {
      obj.state = 'S'; // Downgrade owner from Modified -> Shared on remote read
    }
    if (!obj.sharers.includes(actor)) {
      obj.sharers.push(actor);
    }
    const durationMs = Number((performance.now() - t0).toFixed(4));
    obj.lastOp = { op: 'READ', actor, wasRemote, at: new Date().toISOString(), durationMs };
    return {
      ok: true,
      object: this._public(obj),
      coherenceEvent: wasRemote ? 'REMOTE_FETCH_TO_SHARED' : 'HIT_SHARED_OR_OWNER',
    };
  }

  write(objectId, value, actor = 'controller') {
    const t0 = performance.now();
    if (!this._isValidId(objectId)) {
      return { ok: false, status: 400, error: 'Invalid objectId' };
    }
    if (!this.objects.has(objectId)) {
      this.createOrGet(objectId, value, actor);
      const created = this.objects.get(objectId);
      created.state = 'M';
      created.sharers = [actor];
      return {
        ok: true,
        object: this._public(created),
        coherenceEvent: 'CREATED_MODIFIED',
        invalidatedPeers: [],
      };
    }

    const obj = this.objects.get(objectId);
    this._cleanExpiredLock(obj);
    if (obj.lock && obj.lock.holder !== actor) {
      return {
        ok: false,
        status: 423,
        error: `Object '${objectId}' is locked by '${obj.lock.holder}' until ${obj.lock.expiresAt}`,
      };
    }

    const invalidatedPeers = obj.sharers.filter((s) => s !== actor);
    obj.value = value;
    obj.version += 1;
    obj.owner = actor;
    obj.state = 'M';
    obj.sharers = [actor];
    obj.invalidatedCount += invalidatedPeers.length;
    const nowIso = new Date().toISOString();
    const durationMs = Number((performance.now() - t0).toFixed(4));
    obj.updatedAt = nowIso;
    obj.lastOp = {
      op: 'WRITE',
      actor,
      invalidatedPeers,
      at: nowIso,
      durationMs,
    };
    this._saveState();

    return {
      ok: true,
      object: this._public(obj),
      coherenceEvent: invalidatedPeers.length > 0 ? 'WRITE_INVALIDATE' : 'WRITE_EXCLUSIVE',
      invalidatedPeers,
    };
  }

  acquireLock(objectId, actor, leaseMs = 10_000) {
    const obj = this.objects.get(objectId);
    if (!obj) return { ok: false, status: 404, error: `DSM object '${objectId}' not found` };
    this._cleanExpiredLock(obj);
    if (obj.lock && obj.lock.holder !== actor) {
      return {
        ok: false,
        status: 423,
        error: `Already locked by '${obj.lock.holder}'`,
      };
    }
    const safeLease = Math.max(1000, Math.min(Number(leaseMs) || 10_000, 60_000));
    const expiresAtMs = Date.now() + safeLease;
    obj.lock = {
      holder: actor,
      acquiredAt: new Date().toISOString(),
      expiresAt: new Date(expiresAtMs).toISOString(),
      expiresAtMs,
    };
    return { ok: true, object: this._public(obj) };
  }

  releaseLock(objectId, actor) {
    const obj = this.objects.get(objectId);
    if (!obj) return { ok: false, status: 404, error: `DSM object '${objectId}' not found` };
    this._cleanExpiredLock(obj);
    if (obj.lock && obj.lock.holder !== actor) {
      return { ok: false, status: 403, error: `Lock is held by '${obj.lock.holder}', not '${actor}'` };
    }
    obj.lock = null;
    return { ok: true, object: this._public(obj) };
  }

  listObjects() {
    for (const obj of this.objects.values()) this._cleanExpiredLock(obj);
    return [...this.objects.values()].map((o) => this._public(o));
  }

  _public(obj) {
    return {
      id: obj.id,
      value: obj.value,
      version: obj.version,
      owner: obj.owner,
      state: obj.state,
      sharers: [...obj.sharers],
      lock: obj.lock ? { holder: obj.lock.holder, expiresAt: obj.lock.expiresAt } : null,
      invalidatedCount: obj.invalidatedCount,
      updatedAt: obj.updatedAt,
      lastOp: obj.lastOp,
      runtimeNote: 'Explicit DSM Object API (NOT transparent OS page-fault shared RAM)',
    };
  }
}
