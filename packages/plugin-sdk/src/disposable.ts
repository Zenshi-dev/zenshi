/**
 * Disposable primitives and LIFO effect scope contracts.
 */

export interface Disposable {
  dispose(): void | Promise<void>;
}

export type DisposeFn = () => void | Promise<void>;

export interface EffectScope extends Disposable {
  readonly disposed: boolean;
  onDispose(fn: DisposeFn): Disposable;
  dispose(): Promise<void>;
}

/**
 * Wrap a cleanup callback into an idempotent Disposable.
 */
export function toDisposable(fn: DisposeFn): Disposable {
  let called = false;
  return {
    dispose(): void | Promise<void> {
      if (called) {
        return;
      }
      called = true;
      return fn();
    },
  };
}

/**
 * Check whether an unknown value satisfies the Disposable interface.
 */
export function isDisposable(value: unknown): value is Disposable {
  return (
    typeof value === "object" &&
    value !== null &&
    "dispose" in value &&
    typeof (value as { dispose?: unknown }).dispose === "function"
  );
}

/**
 * Create a lightweight standalone EffectScope enforcing strict LIFO disposal.
 */
export function createEffectScope(): EffectScope {
  let disposed = false;
  const stack: DisposeFn[] = [];

  const scope: EffectScope = {
    get disposed(): boolean {
      return disposed;
    },

    onDispose(fn: DisposeFn): Disposable {
      if (disposed) {
        throw new Error("Cannot register disposer on an already-disposed EffectScope.");
      }
      stack.push(fn);
      let active = true;
      return {
        dispose(): void | Promise<void> {
          if (!active) {
            return;
          }
          active = false;
          const idx = stack.lastIndexOf(fn);
          if (idx !== -1) {
            stack.splice(idx, 1);
          }
          return fn();
        },
      };
    },

    async dispose(): Promise<void> {
      if (disposed) {
        return;
      }
      disposed = true;
      const errors: unknown[] = [];
      while (stack.length > 0) {
        const fn = stack.pop();
        if (!fn) {
          continue;
        }
        try {
          await fn();
        } catch (err: unknown) {
          errors.push(err);
        }
      }
      if (errors.length === 1) {
        throw errors[0];
      }
      if (errors.length > 1) {
        throw new AggregateError(errors, `EffectScope disposal failed with ${errors.length} errors.`);
      }
    },
  };

  return scope;
}
