import { isAllowedBaseUrl, isHostnameMatch, redactSecrets } from "./security.mjs";
import { resolveReasoningEffort } from "./config.mjs";

function parseRetryAfterMs(headerVal) {
  if (!headerVal) return null;
  const secs = Number(headerVal);
  if (Number.isFinite(secs) && secs >= 0) {
    return Math.min(30_000, Math.round(secs * 1000));
  }
  const dateMs = Date.parse(headerVal);
  if (Number.isFinite(dateMs)) {
    return Math.min(30_000, Math.max(0, dateMs - Date.now()));
  }
  return null;
}

function backoffDelayMs(attempt, retryAfterHeader) {
  const hinted = parseRetryAfterMs(retryAfterHeader);
  if (hinted !== null) return hinted;
  const base = Math.min(10_000, 600 * 2 ** (attempt - 1));
  const jitter = Math.floor(Math.random() * 350);
  return base + jitter;
}

function sleepAbortable(ms, signal) {
  if (!ms || ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error("Request cancelled"));
      return;
    }
    const onAbort = () => {
      clearTimeout(t);
      reject(new Error("Request cancelled"));
    };
    const t = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function makeNonRetryableError(message) {
  const err = new Error(message);
  err.retryable = false;
  return err;
}

export async function callWorkerChat(
  cfg,
  messages,
  { maxTokens = 16384, temperature = 0.2, reasoningEffort, toolName = "", signal } = {}
) {
  if (signal?.aborted) {
    throw makeNonRetryableError("Request cancelled");
  }
  if (!isAllowedBaseUrl(cfg.baseUrl)) {
    throw makeNonRetryableError(
      `Blocked disallowed baseUrl "${cfg.baseUrl}": must use https:// (http:// is allowed only for localhost, 127.0.0.1, or [::1]).`
    );
  }
  if (!cfg.apiKey && cfg.activePreset !== "ollama") {
    throw makeNonRetryableError(
      `Missing API key for preset "${cfg.activePreset}". Configure it in Offload Monitor -> Setup Wizard (or ${cfg.configPath}).`
    );
  }

  // Always redact inline secret patterns from outbound messages before leaving the machine
  let totalRedactions = 0;
  const safeMessages = messages.map((m) => {
    if (typeof m.content !== "string") return m;
    const { text, redactionsCount } = redactSecrets(m.content);
    totalRedactions += redactionsCount;
    return { ...m, content: text };
  });

  const url = `${cfg.baseUrl}/chat/completions`;
  const headers = {
    "Content-Type": "application/json",
  };
  if (cfg.apiKey) {
    headers.Authorization = `Bearer ${cfg.apiKey}`;
  }
  if (isHostnameMatch(cfg.baseUrl, "openrouter.ai")) {
    headers["HTTP-Referer"] = "https://antigravity.google";
    headers["X-Title"] = "Antigravity Offload Worker";
  }

  let effort = reasoningEffort !== undefined ? reasoningEffort : resolveReasoningEffort(cfg, toolName);
  let currentMaxTokens = maxTokens;
  const maxAttempts = 3;
  let lastError;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    if (signal?.aborted) {
      throw makeNonRetryableError("Request cancelled");
    }
    const payloadObj = {
      model: cfg.model,
      messages: safeMessages,
      temperature,
      max_tokens: currentMaxTokens,
    };
    if (effort) {
      payloadObj.reasoning_effort = effort;
    }
    const body = JSON.stringify(payloadObj);
    const controller = new AbortController();
    const onExternalAbort = () => controller.abort();
    signal?.addEventListener("abort", onExternalAbort, { once: true });
    const timer = setTimeout(() => controller.abort(), cfg.timeoutMs);
    const start = Date.now();
    try {
      const res = await fetch(url, {
        method: "POST",
        headers,
        body,
        signal: controller.signal,
      });

      if (!res.ok) {
        const rawErrText = await res.text().catch(() => "");
        const safeErrText = redactSecrets(rawErrText).text.slice(0, 500);

        // Auto-fallback if provider/model rejects reasoning_effort parameter
        if (
          effort &&
          (res.status === 400 || res.status === 422) &&
          /reasoning[_-]?effort|unrecognized|unknown field|extra_forbidden/i.test(safeErrText) &&
          attempt < maxAttempts
        ) {
          effort = "";
          continue;
        }

        if ((res.status === 429 || res.status >= 500) && attempt < maxAttempts) {
          const delay = backoffDelayMs(attempt, res.headers?.get?.("retry-after"));
          await sleepAbortable(delay, signal);
          continue;
        }
        throw makeNonRetryableError(`HTTP ${res.status} from ${url}: ${safeErrText}`);
      }

      const rawBody = await res.text();
      let data;
      try {
        data = JSON.parse(rawBody);
      } catch {
        const preview = redactSecrets(rawBody).text.slice(0, 220).replace(/\s+/g, " ");
        throw makeNonRetryableError(`Worker returned non-JSON HTTP ${res.status} from ${url}: ${preview}`);
      }
      const latencyMs = Date.now() - start;
      const choice = data?.choices?.[0];
      const rawContent = choice?.message?.content;
      const content =
        typeof rawContent === "string"
          ? rawContent.trim()
          : Array.isArray(rawContent)
            ? rawContent.map((p) => (typeof p === "string" ? p : p?.text || "")).join("").trim()
            : "";
      const finishReason = choice?.finish_reason || "unknown";
      const usage = data?.usage || {};

      if (!content && finishReason === "length" && currentMaxTokens < 32768 && attempt < maxAttempts) {
        currentMaxTokens = Math.min(32768, currentMaxTokens * 2);
        continue;
      }

      if (!content) {
        throw makeNonRetryableError(
          `Worker returned empty content (finish_reason=${finishReason}, max_tokens=${currentMaxTokens}, completion_tokens=${usage.completion_tokens ?? "?"}).`
        );
      }

      return {
        content,
        modelReturned: data?.model || cfg.model,
        finishReason,
        latencyMs,
        effortUsed: effort || "default",
        redactionsCount: totalRedactions,
        promptTokens: Number(usage.prompt_tokens || 0),
        completionTokens: Number(usage.completion_tokens || 0),
        totalTokens: Number(usage.total_tokens || 0),
      };
    } catch (err) {
      if (signal?.aborted) {
        throw makeNonRetryableError("Request cancelled");
      }
      lastError = err;
      const isRetryableNet =
        err?.retryable !== false &&
        (err?.name === "AbortError" ||
          /fetch failed|ECONNRESET|ETIMEDOUT|UND_ERR_SOCKET|socket hang up/i.test(err?.message || ""));
      if (attempt < maxAttempts && isRetryableNet) {
        await sleepAbortable(backoffDelayMs(attempt, null), signal);
        continue;
      }
      throw err;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onExternalAbort);
    }
  }
  throw lastError;
}
