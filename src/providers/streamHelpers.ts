export interface ProviderTimeouts {
  connectTimeoutMs?: number;
  firstTokenTimeoutMs?: number;
  requestTimeoutMs?: number;
}

export function createAbortError(message: string): Error {
  const err = new Error(message);
  err.name = "AbortError";
  return err;
}

export function isAbortError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as { name?: string; message?: string };
  return e.name === "AbortError" || e.message === "The operation was aborted.";
}

export function createLinkedAbortController(
  externalSignal?: AbortSignal,
  timeouts: ProviderTimeouts = {}
) {
  const controller = new AbortController();
  let connectTimer: ReturnType<typeof setTimeout> | undefined;
  let firstTokenTimer: ReturnType<typeof setTimeout> | undefined;
  let requestTimer: ReturnType<typeof setTimeout> | undefined;
  let gotFirstToken = false;

  const abortWith = (reason: string) => {
    if (!controller.signal.aborted) {
      controller.abort(createAbortError(reason));
    }
  };

  const onExternalAbort = () => {
    const reason =
      externalSignal?.reason instanceof Error
        ? externalSignal.reason.message
        : typeof externalSignal?.reason === "string"
        ? externalSignal.reason
        : "Request aborted by caller";
    abortWith(reason);
  };

  if (externalSignal) {
    if (externalSignal.aborted) {
      onExternalAbort();
    } else {
      externalSignal.addEventListener("abort", onExternalAbort, { once: true });
    }
  }

  if (timeouts.connectTimeoutMs && timeouts.connectTimeoutMs > 0) {
    connectTimer = setTimeout(() => {
      abortWith(`Provider connection timed out after ${timeouts.connectTimeoutMs}ms`);
    }, timeouts.connectTimeoutMs);
  }

  if (timeouts.requestTimeoutMs && timeouts.requestTimeoutMs > 0) {
    requestTimer = setTimeout(() => {
      abortWith(`Provider request timed out after ${timeouts.requestTimeoutMs}ms`);
    }, timeouts.requestTimeoutMs);
  }

  const markConnected = () => {
    if (connectTimer) {
      clearTimeout(connectTimer);
      connectTimer = undefined;
    }
    if (!gotFirstToken && timeouts.firstTokenTimeoutMs && timeouts.firstTokenTimeoutMs > 0) {
      firstTokenTimer = setTimeout(() => {
        abortWith(`Provider first-token timeout after ${timeouts.firstTokenTimeoutMs}ms`);
      }, timeouts.firstTokenTimeoutMs);
    }
  };

  const markTokenReceived = () => {
    gotFirstToken = true;
    if (firstTokenTimer) {
      clearTimeout(firstTokenTimer);
      firstTokenTimer = undefined;
    }
  };

  const cleanup = () => {
    if (connectTimer) clearTimeout(connectTimer);
    if (firstTokenTimer) clearTimeout(firstTokenTimer);
    if (requestTimer) clearTimeout(requestTimer);
    if (externalSignal) {
      externalSignal.removeEventListener("abort", onExternalAbort);
    }
  };

  return {
    controller,
    signal: controller.signal,
    markConnected,
    markTokenReceived,
    cleanup
  };
}
