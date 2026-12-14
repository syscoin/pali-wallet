import { detectActivityNotifications, type ActivityNotificationBaseline, type ActivityNotificationScope } from '../../../../source/shared/activityNotifications.ts';
import type { CompactHistoryCheckpointStore } from '../../../../source/wallet/utxoCompactDiscovery.ts';
import type { GuardianRecoveryObservation } from '../../../../source/utils/smartAccount/guardianStatus.ts';
import type { NativeNotificationScope, NotificationDelivery, NotificationDocument, NotificationEnableOptions, NotificationRoute, NotificationSnapshot, NotificationStore } from './types.ts';
import { notificationCapabilities } from './capabilities.ts';

export const NOTIFICATION_LIMITS = Object.freeze({ scopes: 64, events: 128, scopesPerRun: 8, runMs: 25000 });
export const emptyNotificationDocument = (): NotificationDocument => ({ scopes: [], events: [], cursor: 0 });
const aborted = () => { throw new Error('Notification work expired'); };
// Foreground/background coordinators share the same physical OS delivery owner.
const taskSync = new WeakMap<NotificationDelivery, Promise<void>>();
// Permission observations and explicit grants share one owner across both runtimes.
const permissionOwners = new WeakMap<NotificationDelivery, object>();
const supersededPermission = new Error('Notification permission changed');

function extendsPaymentWindows(previous: NativeNotificationScope, candidate: NativeNotificationScope) {
  const { paymentWatchPages: before = [], ...owner } = previous;
  const { paymentWatchPages: after = [], ...current } = candidate;
  // Only the guarded native catalogue can append derived public windows.
  // Keep the entire registration and all previously granted pages identical.
  return (owner.accountType === 'HDAccount' || owner.accountType === 'Imported') &&
    owner.isAccount === true && owner.identifier?.startsWith('p2mrw1:') &&
    JSON.stringify(owner) === JSON.stringify(current) && after.length > before.length &&
    before.every((page, index) => page === after[index]) &&
    new Set([owner.identifier, ...after]).size === after.length + 1;
}

/** The injected reader has only public read capabilities, never a live wallet controller. */
export class NativeNotificationCoordinator {
  private snapshot: NotificationSnapshot = Object.freeze({ status: 'loading', enabledScopeIds: [], permission: 'unknown', background: 'unknown', pendingEventId: null, lastRunAt: null });
  private listeners = new Set<() => void>();
  private running: Promise<void> | null = null;
  private inflight = new Map<string, { scope: NativeNotificationScope; generation: string; controller: AbortController }>();
  private readonly ports: {
    store: NotificationStore; delivery: NotificationDelivery;
    normalize(scope: NativeNotificationScope): NativeNotificationScope;
    factScope(scope: NativeNotificationScope): ActivityNotificationScope;
    read(scope: NativeNotificationScope, previous: ActivityNotificationBaseline | null, signal: AbortSignal, guard: () => void, checkpoint?: CompactHistoryCheckpointStore): Promise<{ transactions: readonly unknown[]; guardianObservation?: GuardianRecoveryObservation; historyReadSucceeded: boolean; historyReadComplete?: boolean }>;
    randomId(): string; now?: () => number;
  };
  constructor(ports: NativeNotificationCoordinator['ports']) { this.ports = ports; }
  private transact<T>(action: (document: NotificationDocument) => Promise<T> | T, assertCurrent: () => void = () => undefined): Promise<T> {
    return this.ports.store.transact(action, assertCurrent);
  }
  getSnapshot = () => this.snapshot;
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  private publish(change: Partial<NotificationSnapshot>) { this.snapshot = Object.freeze({ ...this.snapshot, ...change }); for (const listener of this.listeners) listener(); }
  private now() { return (this.ports.now ?? Date.now)(); }
  private async refresh() {
    const enabledScopeIds = await this.transact((doc) => Object.freeze(doc.scopes.map((entry) => entry.scope.id)));
    this.publish({ status: 'ready', enabledScopeIds });
  }
  private syncTask() {
    const { delivery } = this.ports;
    const work = (taskSync.get(delivery) ?? Promise.resolve()).catch(() => undefined).then(async () => {
      let enabled: boolean;
      try { enabled = await this.transact(doc => doc.scopes.length > 0); }
      catch (error) { await delivery.unregister(); throw error; }
      if (enabled) await delivery.register(); else await delivery.unregister();
    });
    taskSync.set(delivery, work);
    return work;
  }
  async load() {
    const permissionOwner = {};
    permissionOwners.set(this.ports.delivery, permissionOwner);
    const current = () => { if (permissionOwners.get(this.ports.delivery) !== permissionOwner) throw supersededPermission; };
    try {
      const permission = await this.ports.delivery.permission(false);
      const background = await this.ports.delivery.backgroundStatus();
      current();
      this.publish({ permission, background });
      if (permission !== 'granted') await this.revoke(() => true, current);
      else {
        const ids = await this.transact((doc) => doc.events.map((event) => event.id));
        await this.ports.delivery.prune(ids);
        await this.refresh();
        await this.syncTask();
      }
    } catch {
      if (permissionOwners.get(this.ports.delivery) !== permissionOwner) return;
      this.publish({ status: 'unavailable' });
      // Corrupt/unreadable enrollment cannot authorize an old OS notification.
      await Promise.allSettled([this.ports.delivery.prune([]), this.syncTask()]);
    }
  }
  async enable(inputs: readonly NativeNotificationScope[], assertCurrent: () => void, options: NotificationEnableOptions) {
    const check = () => { if (assertCurrent() !== undefined) throw new Error('Alert enrollment changed'); };
    check();
    if (!inputs.length || inputs.length > NOTIFICATION_LIMITS.scopes) throw new Error('Choose accounts for alerts');
    const scopes = inputs.map(this.ports.normalize);
    if (new Set(scopes.map((scope) => scope.id)).size !== scopes.length) throw new Error('Duplicate alert scope');
    if (scopes.some(scope => {
      const capability = notificationCapabilities(scope);
      return !capability.transactions && !capability.guardian;
    })) throw new Error('Alerts are unavailable for this account and network');
    const permission = await this.ports.delivery.permission(options.requestPermission, options.onPermissionPresentation);
    check();
    if (permission === 'granted') permissionOwners.set(this.ports.delivery, {});
    this.publish({ permission });
    if (permission !== 'granted') throw new Error('Allow notifications in device settings to enable alerts');
    await this.ports.store.initialize();
    check();
    const addedGenerations = new Set<string>();
    try {
      await this.transact((doc) => {
      check();
      const added = scopes.filter((scope) => !doc.scopes.some((entry) => entry.scope.id === scope.id));
      if (doc.scopes.length + added.length > NOTIFICATION_LIMITS.scopes) throw new Error('Too many alert accounts');
      for (const scope of scopes) {
        const previous = doc.scopes.find((entry) => entry.scope.id === scope.id);
        if (previous && JSON.stringify(previous.scope) !== JSON.stringify(scope)) throw new Error('Alert registration changed; turn alerts off before enabling it again');
        if (!previous) {
          const generation = this.ports.randomId(); addedGenerations.add(generation);
          doc.scopes.push({ scope, generation, baseline: null, enrolledAt: this.now() });
        }
      }
      check();
    }, check);
    check();
    await this.syncTask();
    check();
    await this.refresh();
    check();
    // First complete public snapshot establishes a silent baseline, including empty accounts.
    await this.runForeground();
    check();
    } catch (error) {
      // Only this attempt's newly enrolled generations are rolled back; a
      // concurrent newer enrollment or an existing user's choice is retained.
      if (addedGenerations.size) await this.revoke((_scope, generation) => addedGenerations.has(generation));
      throw error;
    }
  }
  async replaceScopes(inputs: readonly NativeNotificationScope[]) {
    const current = inputs.map(this.ports.normalize);
    await this.revoke((scope) => !current.some((entry) => entry.id === scope.id && JSON.stringify(entry) === JSON.stringify(scope)));
  }
  async replaceAccountTypes(accountTypes: readonly string[], inputs: readonly NativeNotificationScope[],
    assertCurrent: () => void, change: 'catalogue' | 'payment-page' = 'catalogue') {
    const current = new Map(inputs.map(this.ports.normalize).map(scope => [scope.id, scope]));
    if (current.size !== inputs.length) throw new Error('Duplicate alert scope');
    try {
      assertCurrent();
      await this.revoke((scope) => accountTypes.includes(scope.accountType) &&
        JSON.stringify(current.get(scope.id)) !== JSON.stringify(scope), assertCurrent, current, change);
    } catch (error) {
      assertCurrent();
      this.publish({ status: 'unavailable' });
      throw error;
    }
  }
  async disableScope(id: string) { await this.revoke((scope) => scope.id === id); }
  async disableOwner(accountType: string, accountId: string) { await this.revoke((scope) => scope.accountType === accountType && scope.accountId === accountId); }
  async disableAll() { await this.revoke(() => true); }
  private async revoke(predicate: (scope: NativeNotificationScope, generation: string) => boolean,
    assertCurrent: () => void = () => undefined, catalogue?: ReadonlyMap<string, NativeNotificationScope>,
    change?: 'catalogue' | 'payment-page') {
    const removed = await this.transact((doc) => {
      const ids = new Set<string>();
      for (const entry of doc.scopes) {
        if (!predicate(entry.scope, entry.generation)) continue;
        const candidate = catalogue?.get(entry.scope.id);
        if (candidate && extendsPaymentWindows(entry.scope, candidate)) entry.scope = candidate;
        else ids.add(entry.scope.id);
      }
      // A verified page append keeps the OS delivery task and scheduled notices.
      // Fall back to full cleanup if another runtime changed enrollment.
      if (change === 'payment-page' && !ids.size && this.snapshot.status === 'ready' &&
          doc.scopes.length === this.snapshot.enabledScopeIds.length &&
          doc.scopes.every((entry, index) => entry.scope.id === this.snapshot.enabledScopeIds[index])) return null;
      doc.scopes = doc.scopes.filter((entry) => !ids.has(entry.scope.id));
      const removed = doc.events.filter((event) => ids.has(event.scopeId)).map((event) => event.id);
      doc.events = doc.events.filter((event) => !ids.has(event.scopeId));
      return removed;
    }, assertCurrent);
    // Stop reads of the old scope after the change is durable, even if OS
    // notification cleanup itself now fails.
    for (const active of this.inflight.values())
      if (predicate(active.scope, active.generation)) active.controller.abort();
    if (removed === null) {
      // Invalidate choices captured by an open notification settings screen.
      this.publish({});
      return;
    }
    await Promise.all(removed.map((id) => this.ports.delivery.remove(id)));
    // Native enumeration also finds a notice posted just before a crashed process.
    const keep = await this.transact((doc) => doc.events.map((event) => event.id));
    await this.ports.delivery.prune(keep);
    await this.refresh();
    await this.syncTask();
    if (this.snapshot.pendingEventId && !keep.includes(this.snapshot.pendingEventId)) this.publish({ pendingEventId: null });
  }
  recordTap(id: unknown) { if (typeof id === 'string' && /^pali-alert-[0-9a-f]{32}$/.test(id)) this.publish({ pendingEventId: id, tapRevision: (this.snapshot.tapRevision ?? 0) + 1 }); }
  async getPendingOwner(): Promise<Readonly<{ accountId: string; accountType: string }> | null> {
    const id = this.snapshot.pendingEventId;
    if (!id) return null;
    return this.transact((doc) => {
      const event = doc.events.find((entry) => entry.id === id);
      const enrolled = event && doc.scopes.find((entry) => entry.scope.id === event.scopeId && entry.generation === event.generation);
      if (!enrolled || this.snapshot.pendingEventId !== id) return null;
      return Object.freeze({ accountId: enrolled.scope.accountId, accountType: enrolled.scope.accountType });
    });
  }
  async shouldPresent(id: unknown): Promise<boolean> {
    if (typeof id !== 'string' || !/^pali-alert-[0-9a-f]{32}$/.test(id)) return false;
    return this.transact((doc) => {
      const event = doc.events.find((entry) => entry.id === id);
      return !!event && doc.scopes.some((entry) => entry.scope.id === event.scopeId && entry.generation === event.generation);
    });
  }
  /** Resolve only the current tap. Its owning screen consumes it after navigation. */
  async readTapAfterUnlock(id: string, revision: number, validateCurrent: (scope: NativeNotificationScope) => boolean): Promise<NotificationRoute | null> {
    if (!this.isCurrentTap(id, revision)) return null;
    const route = await this.transact((doc) => {
      const event = doc.events.find((entry) => entry.id === id);
      const enrolled = event && doc.scopes.find((entry) => entry.scope.id === event.scopeId && entry.generation === event.generation);
      if (!event || !enrolled || !this.isCurrentTap(id, revision) || validateCurrent(enrolled.scope) !== true) return null;
      const scope = enrolled.scope;
      return Object.freeze({ scopeId: scope.id, accountId: scope.accountId, accountType: scope.accountType, networkId: scope.network.id,
        kind: event.fact.kind, ...(event.fact.transactionHash ? { transactionHash: event.fact.transactionHash } : {}) });
    });
    return this.isCurrentTap(id, revision) ? route : null;
  }
  private isCurrentTap(id: string, revision: number) {
    return this.snapshot.pendingEventId === id && this.snapshot.tapRevision === revision;
  }
  consumeTap(id: string, revision: number) {
    if (this.isCurrentTap(id, revision)) this.publish({ pendingEventId: null });
  }
  runForeground = () => this.run();
  run(signal?: AbortSignal): Promise<void> {
    if (this.running) return this.running;
    this.running = (async () => {
      // A delivery/storage failure is retryable, but never grants permission
      // to skip loading and validating the persisted enrollment again.
      if (this.snapshot.status !== 'ready') {
        await this.load();
        if (this.getSnapshot().status !== 'ready') return;
      }
      await this.poll(signal);
    })().catch((error: unknown) => {
      this.publish({ status: 'unavailable' });
      throw error;
    }).finally(() => { this.running = null; });
    return this.running;
  }
  private async poll(external?: AbortSignal) {
    const permissionOwner = {};
    permissionOwners.set(this.ports.delivery, permissionOwner);
    const current = () => { if (permissionOwners.get(this.ports.delivery) !== permissionOwner) throw supersededPermission; };
    const controller = new AbortController();
    const abort = () => controller.abort();
    external?.addEventListener('abort', abort, { once: true });
    if (external?.aborted) abort();
    const timer = setTimeout(abort, NOTIFICATION_LIMITS.runMs);
    try {
      const permission = await this.ports.delivery.permission(false);
      current();
      this.publish({ permission });
      if (permission !== 'granted') { await this.revoke(() => true, current); return; }
      // Already queued notices must get time before slow public reads use the run budget.
      await this.deliverPending(controller.signal);
      const work = await this.transact((doc) => {
        const sorted = [...doc.scopes].sort((a, b) => a.scope.id.localeCompare(b.scope.id));
        const count = Math.min(sorted.length, NOTIFICATION_LIMITS.scopesPerRun);
        const batch = Array.from({ length: count }, (_, index) => sorted[(doc.cursor + index) % sorted.length]!);
        return batch;
      });
      for (const entry of work) {
        if (controller.signal.aborted) break;
        const local = new AbortController();
        const abortRead = () => local.abort();
        controller.signal.addEventListener('abort', abortRead, { once: true });
        const active = { scope: entry.scope, generation: entry.generation, controller: local };
        this.inflight.set(entry.scope.id, active);
        const guard = () => { if (controller.signal.aborted || local.signal.aborted) aborted(); };
        try {
          // The original batch may be stale after another account's await.
          // Re-admit this exact generation immediately before its public read.
          const admitted = await this.transact((doc) => {
            const current = doc.scopes.find(scope => scope.scope.id === entry.scope.id && scope.generation === entry.generation);
            if (!current) return null;
            doc.cursor = doc.scopes.length ? (doc.cursor + 1) % doc.scopes.length : 0;
            return current;
          }, guard);
          if (!admitted) continue;
          guard();
          // Commit scan progress with the baseline, only for this exact enrollment.
          let changeScan: string | undefined;
          const observation = await this.ports.read(admitted.scope, admitted.baseline, local.signal, guard, {
            notificationGeneration: admitted.generation,
            load: async () => admitted.changeScan,
            save: async (_, raw) => { changeScan = raw; },
          });
          guard();
          await this.transact((doc) => {
            const current = doc.scopes.find((scope) => scope.scope.id === entry.scope.id && scope.generation === entry.generation);
            // An expansion keeps its generation and delivery history. Another
            // runtime may still be finishing a read of the old window set.
            if (!current || JSON.stringify(current.scope) !== JSON.stringify(admitted.scope)) return;
            const next = detectActivityNotifications({ scope: this.ports.factScope(current.scope), previous: current.baseline,
              ...observation, observedAt: this.now() });
            current.baseline = next.baseline;
            if (changeScan && current.changeScan === admitted.changeScan) current.changeScan = changeScan;
            for (const fact of next.facts) doc.events.push({ id: this.ports.randomId(), scopeId: current.scope.id,
              generation: current.generation, fact, attempted: false, createdAt: this.now() });
            doc.events = doc.events.slice(-NOTIFICATION_LIMITS.events);
          }, guard);
        } catch { /* One failed public endpoint does not suppress other enabled accounts. */ }
        finally {
          local.abort(); controller.signal.removeEventListener('abort', abortRead);
          if (this.inflight.get(entry.scope.id) === active) this.inflight.delete(entry.scope.id);
        }
      }
      await this.deliverPending(controller.signal);
      const keep = await this.transact((doc) => doc.events.map((event) => event.id));
      await this.ports.delivery.prune(keep);
      this.publish({ lastRunAt: this.now() });
      await this.refresh();
    } catch (error) {
      if (error !== supersededPermission) throw error;
    } finally { clearTimeout(timer); external?.removeEventListener('abort', abort); controller.abort(); }
  }
  private async deliverPending(signal: AbortSignal) {
    // Persist the attempt before entering the OS: process interruption may lose one notice,
    // but never replays a historical event. Do not hold a DB lock across OS callbacks:
    // the foreground presentation handler itself revalidates the same enrollment.
    const pending = await this.transact((doc) => doc.events.filter((event) => !event.attempted).map((event) => event.id));
    for (const id of pending) {
      if (signal.aborted) break;
      const claimed = await this.transact((doc) => {
        const event = doc.events.find((entry) => entry.id === id);
        if (!event || event.attempted || !doc.scopes.some((entry) => entry.scope.id === event.scopeId && entry.generation === event.generation)) return false;
        event.attempted = true;
        return true;
      });
      if (!claimed) continue;
      if (signal.aborted) aborted();
      if (!(await this.shouldPresent(id))) continue;
      try { await this.ports.delivery.post(id); }
      finally {
        // Disable/removal may win while the OS call is pending. Cancel both
        // queued and already-presented forms before allowing the task to end.
        if (!(await this.shouldPresent(id).catch(() => false))) await this.ports.delivery.remove(id);
      }
    }
  }
}
