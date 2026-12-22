import type { ToastDismissReason, ToastInternal, ToastOptions } from "../types";
import { createToastId } from "./id";
import { applyResolvedUpdates, normalizeOptions } from "./normalize-options";
import { isNonEmptyString, resolvePositiveNumber, warn } from "./validation";

type Subscriber = (toasts: ReadonlyArray<ToastInternal>) => void;
type ExitHandler = (reason: ToastDismissReason) => void;

export interface ToastUpdatePayload extends ToastOptions {
    title?: string;
}

class ToastManager {
    private readonly subscribers: Set<Subscriber> = new Set();
    private readonly exitHandlers: Map<string, ExitHandler> = new Map();
    private readonly hostScopes: Map<string, number> = new Map();
    /** Per-scope `maxToasts` overrides, set by mounted hosts. */
    private readonly scopeLimits: Map<string, { readonly max: number }> = new Map();

    private queue: ToastInternal[] = [];
    private active: ToastInternal[] = [];

    private maxToasts: number = 3;
    private maxQueue: number = 50;

    subscribe(fn: Subscriber): () => void {
        this.subscribers.add(fn);
        fn(this.active);
        return () => {
            this.subscribers.delete(fn);
        };
    }

    publish(title: string, options?: ToastOptions): string {
        if (!isNonEmptyString(title)) {
            warn(`toast() called with an empty or non-string title; skipped.`);
            return "";
        }

        const toast: ToastInternal = {
            id: createToastId(),
            title: title.trim(),
            options: normalizeOptions(options),
        };

        const { scope } = toast.options;
        const pending =
            this.countInScope(this.active, scope) +
            this.countInScope(this.queue, scope);

        if (pending >= this.limitFor(scope) + this.maxQueue) {
            warn(
                `Toast queue for scope "${scope}" is full (maxQueue = ${this.maxQueue}); dropping "${toast.title}". ` +
                    `Toasts may be published faster than they are dismissed.`
            );
            return "";
        }

        this.queue.push(toast);
        this.flush();

        return toast.id;
    }

    dismiss(id: string, reason: ToastDismissReason = "programmatic"): void {
        const handler = this.exitHandlers.get(id);
        if (handler) {
            handler(reason);
            return;
        }

        // No mounted item (e.g. the toast is still queued). Fire onDismiss
        // ourselves before detaching, since there is no exit animation to do it.
        const toast =
            this.queue.find((t) => t.id === id) ??
            this.active.find((t) => t.id === id);
        toast?.options.onDismiss?.(reason);
        this.detach(id);
    }

    /**
     * Track a mounted host so we can warn about duplicate providers sharing a
     * scope, which causes duplicated rendering and exit-handler collisions.
     */
    registerHost(scope: string): () => void {
        const count = (this.hostScopes.get(scope) ?? 0) + 1;
        this.hostScopes.set(scope, count);

        if (count > 1) {
            warn(
                `Multiple ToastProvider/ToastHost instances are mounted for scope "${scope}". ` +
                    `Toasts will render duplicated and dismiss handlers may collide. ` +
                    `Mount a single provider per scope.`
            );
        }

        return () => {
            const next = (this.hostScopes.get(scope) ?? 1) - 1;
            if (next <= 0) {
                this.hostScopes.delete(scope);
            } else {
                this.hostScopes.set(scope, next);
            }
        };
    }

    /**
     * Override `maxToasts` for one scope while its host is mounted. The
     * returned cleanup restores the global limit.
     */
    setScopeLimit(scope: string, maxToasts: number): () => void {
        const entry = {
            max: resolvePositiveNumber(maxToasts, this.maxToasts, "maxToasts"),
        };
        this.scopeLimits.set(scope, entry);
        this.rebalance();

        return () => {
            // Another host may have replaced the override in the meantime.
            if (this.scopeLimits.get(scope) === entry) {
                this.scopeLimits.delete(scope);
            }
        };
    }

    registerExit(id: string, handler: ExitHandler): () => void {
        this.exitHandlers.set(id, handler);
        return () => {
            this.exitHandlers.delete(id);
        };
    }

    detach(id: string): void {
        this.active = this.active.filter((t) => t.id !== id);
        this.queue = this.queue.filter((t) => t.id !== id);
        this.exitHandlers.delete(id);
        // Refill from the queue before notifying so the removal and any
        // promotion are reflected in a single render.
        this.fill();
        this.notify();
    }

    update(id: string, updates: ToastUpdatePayload): boolean {
        const transform = (existing: ToastInternal): ToastInternal => {
            const { title: newTitle, ...optionUpdates } = updates;

            const resolvedTitle =
                newTitle !== undefined && isNonEmptyString(newTitle)
                    ? newTitle.trim()
                    : existing.title;

            return {
                id: existing.id,
                title: resolvedTitle,
                options: applyResolvedUpdates(existing.options, optionUpdates),
            };
        };

        const activeIdx = this.active.findIndex((t) => t.id === id);
        if (activeIdx >= 0) {
            const next = [...this.active];
            next[activeIdx] = transform(next[activeIdx]);
            this.active = next;
            // Moving a toast to another scope frees a slot in the old one.
            this.fill();
            this.notify();
            return true;
        }

        const queueIdx = this.queue.findIndex((t) => t.id === id);
        if (queueIdx >= 0) {
            this.queue[queueIdx] = transform(this.queue[queueIdx]);
            // The toast may have moved to a scope with free slots.
            this.flush();
            return true;
        }

        return false;
    }

    configure(config: { maxToasts?: number; maxQueue?: number }): void {
        if (config.maxToasts !== undefined) {
            this.maxToasts = resolvePositiveNumber(
                config.maxToasts,
                this.maxToasts,
                "maxToasts"
            );
        }

        if (config.maxQueue !== undefined) {
            this.maxQueue = resolvePositiveNumber(
                config.maxQueue,
                this.maxQueue,
                "maxQueue"
            );
        }

        this.rebalance();
    }

    private limitFor(scope: string): number {
        return this.scopeLimits.get(scope)?.max ?? this.maxToasts;
    }

    private countInScope(
        toasts: ReadonlyArray<ToastInternal>,
        scope: string
    ): number {
        return toasts.filter((t) => t.options.scope === scope).length;
    }

    /**
     * Promote queued toasts into the active set, filling each scope up to its
     * own limit. Returns true if it changed.
     */
    private fill(): boolean {
        if (this.queue.length === 0) return false;

        const { kept, overflow } = this.splitByLimit(
            [...this.active, ...this.queue],
            new Set(this.active.map((t) => t.id))
        );
        if (kept.length === this.active.length) return false;

        this.active = kept;
        this.queue = overflow;
        return true;
    }

    /**
     * Apply changed limits. Toasts already on screen stay until dismissed, but
     * active ones that no host has rendered yet go back to the queue.
     */
    private rebalance(): void {
        const before = this.active;
        const { kept, overflow } = this.splitByLimit(
            [...this.active, ...this.queue],
            new Set(this.exitHandlers.keys())
        );
        this.active = kept;
        this.queue = overflow;

        const changed =
            kept.length !== before.length ||
            kept.some((t, i) => t !== before[i]);
        if (changed) this.notify();
    }

    /**
     * Split toasts, in order, into those that fit their scope's limit and the
     * rest. Pinned toasts are always kept and take up slots first.
     */
    private splitByLimit(
        toasts: ReadonlyArray<ToastInternal>,
        pinned: ReadonlySet<string>
    ): { kept: ToastInternal[]; overflow: ToastInternal[] } {
        const used = new Map<string, number>();
        const take = (scope: string): void => {
            used.set(scope, (used.get(scope) ?? 0) + 1);
        };
        toasts.forEach((t) => {
            if (pinned.has(t.id)) take(t.options.scope);
        });

        const kept: ToastInternal[] = [];
        const overflow: ToastInternal[] = [];
        toasts.forEach((t) => {
            const { scope } = t.options;
            if (pinned.has(t.id)) {
                kept.push(t);
            } else if ((used.get(scope) ?? 0) < this.limitFor(scope)) {
                take(scope);
                kept.push(t);
            } else {
                overflow.push(t);
            }
        });
        return { kept, overflow };
    }

    private flush(): void {
        if (this.fill()) this.notify();
    }

    private notify(): void {
        const snapshot: ReadonlyArray<ToastInternal> = [...this.active];
        this.subscribers.forEach((fn) => fn(snapshot));
    }
}

export const toastManager: ToastManager = new ToastManager();
