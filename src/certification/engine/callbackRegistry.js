/**
 * Run-scoped callback registry for mock counterparty endpoints mounted at
 * /ocpi-cert/:projectId/:runToken/*
 *
 * Captures incoming requests from a client under test during:
 * - Credentials handshake (GET /versions, GET /2.2.1/)
 * - Async CommandResult callbacks (POST /commands/callback/:corrId)
 * - Async ChargingProfileResult callbacks (POST /chargingprofiles/callback/:corrId)
 * - Client-initiated pushes for interactive/semi-automated tests
 */

const callbackLog = new Map(); // key = `${projectId}:${runToken}` -> array of events
const waiters = new Map(); // key = `${projectId}:${runToken}:${matchTag}` -> resolver[]
const MAX_EVENTS_PER_KEY = 200;

function makeKey(projectId, runToken) {
  return `${String(projectId)}:${String(runToken)}`;
}

function recordCallbackEvent(projectId, runToken, event) {
  const key = makeKey(projectId, runToken);
  if (!callbackLog.has(key)) callbackLog.set(key, []);
  const arr = callbackLog.get(key);
  const enriched = {
    ...event,
    receivedAt: new Date().toISOString(),
  };
  arr.unshift(enriched);
  if (arr.length > MAX_EVENTS_PER_KEY) {
    arr.length = MAX_EVENTS_PER_KEY;
  }

  // Wake any pending waiter matching tag or wildcard
  const tagKey = `${key}:${event.tag || "*"}`;
  const anyKey = `${key}:*`;
  for (const wk of [tagKey, anyKey]) {
    const list = waiters.get(wk);
    if (list && list.length) {
      while (list.length) {
        const resolve = list.shift();
        resolve(enriched);
      }
      waiters.delete(wk);
    }
  }
  return enriched;
}

function getCallbackEvents(projectId, runToken, limit = 50) {
  const key = makeKey(projectId, runToken);
  return (callbackLog.get(key) || []).slice(0, limit);
}

function clearCallbackEvents(projectId, runToken) {
  callbackLog.delete(makeKey(projectId, runToken));
}

function waitForCallback(projectId, runToken, tag = "*", timeoutMs = 15000) {
  const key = makeKey(projectId, runToken);
  const wk = `${key}:${tag}`;
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      const list = waiters.get(wk);
      if (list) {
        const idx = list.indexOf(onEvent);
        if (idx >= 0) list.splice(idx, 1);
      }
      resolve(null);
    }, timeoutMs);

    function onEvent(evt) {
      clearTimeout(timer);
      resolve(evt);
    }

    if (!waiters.has(wk)) waiters.set(wk, []);
    waiters.get(wk).push(onEvent);
  });
}

module.exports = {
  recordCallbackEvent,
  getCallbackEvents,
  clearCallbackEvents,
  waitForCallback,
};
