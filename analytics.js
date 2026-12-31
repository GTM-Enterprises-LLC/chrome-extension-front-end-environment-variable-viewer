/*
 * EnvVars usage analytics, sent with the GA4 Measurement Protocol.
 *
 * Manifest V3 extensions cannot load gtag.js, so events are POSTed straight
 * to Google Analytics. Only the events and parameters declared in
 * EVENT_SCHEMA can leave the browser. Every parameter is an enum value, a
 * non-negative integer or a version string. There is no free-text parameter,
 * so page URLs, hostnames, variable names, variable values and search terms
 * cannot be sent, even by a mistaken call.
 *
 * Analytics is on by default (opt-out). Turning it off deletes the random
 * install ID and stops all sending. It is also off whenever
 * analytics-config.js has no credentials, which is the case for the copy in
 * the repository: scripts/package.js writes the real values into the release
 * build. See ANALYTICS.md.
 *
 * Loaded by popup.html and background.js, and by Node for tests.
 */
(function (root) {
  'use strict';

  const ENDPOINT = 'https://www.google-analytics.com/mp/collect';
  const DEBUG_ENDPOINT = 'https://www.google-analytics.com/debug/mp/collect';
  const SESSION_TIMEOUT_MS = 30 * 60 * 1000;
  const ENGAGEMENT_TIME_MSEC = 100;
  const MAX_COUNT = 1000000;
  const MAX_QUEUE = 50;

  const STORAGE_KEYS = Object.freeze({
    enabled: 'analyticsEnabled',
    clientId: 'analyticsClientId',
    session: 'analyticsSession',
  });

  const FRAMEWORKS = ['react', 'vite', 'next', 'vue', 'nuxt', 'gatsby', 'angular'];

  // Parameter validators: each returns the value to send, or undefined to drop it.
  const oneOf = (values) => (value) => (values.includes(value) ? value : undefined);
  const count = (value) => (Number.isInteger(value) && value >= 0 ? Math.min(value, MAX_COUNT) : undefined);
  const version = (value) =>
    typeof value === 'string' && /^\d{1,5}(\.\d{1,5}){0,3}$/.test(value) ? value : undefined;

  // The complete list of what can be sent. Anything not listed here is dropped.
  const EVENT_SCHEMA = Object.freeze({
    extension_installed: {},
    extension_updated: { previous_version: version },
    scan_completed: {
      trigger: oneOf(['open', 'refresh']),
      result: oneOf(['found', 'none', 'error']),
      error_type: oneOf(['restricted_page', 'no_tab', 'other']),
      framework: oneOf([...FRAMEWORKS, 'other', 'none']),
      framework_count: count,
      var_count: count,
      secret_count: count,
      scripts_scanned: count,
      duration_ms: count,
    },
    tab_switched: { tab: oneOf(['variables', 'search']) },
    filter_applied: { filter: oneOf(['all', 'node', 'secrets', ...FRAMEWORKS]) },
    search_used: { surface: oneOf(['variables', 'scripts']) },
    copy_value: {},
    copy_all: { var_count: count },
    export_file: { format: oneOf(['json', 'env']), var_count: count },
    theme_changed: { theme: oneOf(['light', 'dark']) },
    outbound_click: { target: oneOf(['donate', 'website', 'feedback']) },
    review_prompt: { action: oneOf(['shown', 'review', 'problem', 'dismiss']), ask_number: count },
  });

  const hasOwn = (object, key) => Object.prototype.hasOwnProperty.call(object, key);

  /** Returns { name, params } holding only schema-approved values, or null for an unknown event. */
  function sanitizeEvent(name, params) {
    if (typeof name !== 'string' || !hasOwn(EVENT_SCHEMA, name)) return null;
    const schema = EVENT_SCHEMA[name];
    const clean = {};
    for (const key of Object.keys(schema)) {
      if (params && typeof params === 'object' && hasOwn(params, key)) {
        const value = schema[key](params[key]);
        if (value !== undefined) clean[key] = value;
      }
    }
    return { name, params: clean };
  }

  function isConfigured(config) {
    return Boolean(
      config &&
        typeof config.measurementId === 'string' &&
        /^G-[A-Z0-9]{4,}$/.test(config.measurementId) &&
        typeof config.apiSecret === 'string' &&
        config.apiSecret.length > 0
    );
  }

  /** Maps a scan failure to a category, so the error message itself is never sent. */
  function classifyScanError(error) {
    const message = String((error && error.message) || error || '');
    if (/cannot access|cannot be scripted|must request permission|error page|(chrome|edge|about|devtools|chrome-extension):/i.test(message)) {
      return 'restricted_page';
    }
    if (/no tab|reading 'id'/i.test(message)) return 'no_tab';
    return 'other';
  }

  const PREFIX_FRAMEWORKS = [
    ['REACT_APP_', 'react'],
    ['VITE_', 'vite'],
    ['NEXT_PUBLIC_', 'next'],
    ['VUE_APP_', 'vue'],
    ['NUXT_PUBLIC_', 'nuxt'],
    ['GATSBY_', 'gatsby'],
  ];
  const SOURCE_FRAMEWORKS = [
    [/angular/i, 'angular'],
    [/next\.js/i, 'next'],
    [/nuxt/i, 'nuxt'],
    [/vite/i, 'vite'],
    [/vue/i, 'vue'],
  ];

  function frameworkOf(key, source) {
    for (const [prefix, framework] of PREFIX_FRAMEWORKS) {
      if (key.startsWith(prefix)) return framework;
    }
    for (const [pattern, framework] of SOURCE_FRAMEWORKS) {
      if (pattern.test(source || '')) return framework;
    }
    return null;
  }

  /**
   * Summarizes detected variables ({ KEY: { value, source } }) as the framework
   * with the most variables and the number of distinct frameworks seen.
   */
  function detectFramework(vars) {
    const keys = Object.keys(vars || {});
    const counts = {};
    for (const key of keys) {
      const framework = frameworkOf(key, vars[key] && vars[key].source);
      if (framework) counts[framework] = (counts[framework] || 0) + 1;
    }
    const ranked = Object.entries(counts).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    if (ranked.length > 0) return { framework: ranked[0][0], framework_count: ranked.length };
    return { framework: keys.length > 0 ? 'other' : 'none', framework_count: 0 };
  }

  /**
   * deps:
   *   config            { measurementId, apiSecret, debug }
   *   storage           { local, session } with promise-based get/set/remove (chrome.storage shape)
   *   fetch             fetch implementation
   *   extensionVersion  manifest version, sent with every event
   *   randomInt         () => random 32-bit unsigned integer, for the install ID
   *   now               () => epoch ms
   *   logger            console-like
   */
  function createAnalytics(deps) {
    const {
      config = {},
      storage,
      fetch: fetchImpl,
      extensionVersion,
      randomInt,
      now = () => Date.now(),
      logger = console,
    } = deps;

    const configured = isConfigured(config);
    const endpoint = config.debug ? DEBUG_ENDPOINT : ENDPOINT;
    const appVersion = version(extensionVersion);
    let state = null;
    let initPromise = null;
    let queue = [];

    // GA expects "<random number>.<unix seconds>", the format gtag uses.
    function newClientId() {
      return `${randomInt() >>> 0}.${Math.floor(now() / 1000)}`;
    }

    async function loadState() {
      const local = await storage.local.get([STORAGE_KEYS.enabled, STORAGE_KEYS.clientId]);
      const enabled = local[STORAGE_KEYS.enabled] !== false;
      let clientId = typeof local[STORAGE_KEYS.clientId] === 'string' ? local[STORAGE_KEYS.clientId] : undefined;
      if (configured && enabled && !clientId) {
        clientId = newClientId();
        await storage.local.set({ [STORAGE_KEYS.clientId]: clientId });
      }
      let session;
      if (storage.session) {
        session = (await storage.session.get(STORAGE_KEYS.session))[STORAGE_KEYS.session];
      }
      return { enabled, clientId, session };
    }

    /** Loads the preference, install ID and session once. Events tracked earlier wait for it. */
    function init() {
      if (!initPromise) {
        initPromise = loadState()
          .then((loaded) => {
            state = loaded;
          })
          .catch(() => {
            // Fail closed: if storage cannot be read, send nothing from this page.
            state = { enabled: false };
          })
          .then(() => {
            const pending = queue;
            queue = [];
            pending.forEach((item) => send(item.event).then(item.resolve));
          });
      }
      return initPromise;
    }

    function sessionId() {
      const time = now();
      const previous = state.session;
      const id =
        previous && typeof previous.id === 'string' && time - previous.lastActivity <= SESSION_TIMEOUT_MS
          ? previous.id
          : String(time);
      state.session = { id, lastActivity: time };
      if (storage.session) {
        try {
          Promise.resolve(storage.session.set({ [STORAGE_KEYS.session]: state.session })).catch(() => {});
        } catch (_) {
          /* session storage is best effort */
        }
      }
      return id;
    }

    function buildPayload(event) {
      const params = {
        ...event.params,
        session_id: sessionId(),
        engagement_time_msec: ENGAGEMENT_TIME_MSEC,
      };
      if (appVersion) params.extension_version = appVersion;
      const payload = {
        client_id: state.clientId,
        consent: { ad_user_data: 'DENIED', ad_personalization: 'DENIED' },
        events: [{ name: event.name, params }],
      };
      if (appVersion) payload.user_properties = { extension_version: { value: appVersion } };
      // Debug requests go to the validation endpoint; ask it to report every problem.
      if (config.debug) payload.validation_behavior = 'ENFORCE_RECOMMENDATIONS';
      return payload;
    }

    // Calls fetch synchronously once state is loaded, so a click that closes the
    // popup (such as opening a link) still gets its request out, with keepalive.
    function send(event) {
      if (!state || !state.enabled || !state.clientId) return Promise.resolve(false);
      const url =
        `${endpoint}?measurement_id=${encodeURIComponent(config.measurementId)}` +
        `&api_secret=${encodeURIComponent(config.apiSecret)}`;
      let request;
      try {
        request = fetchImpl(url, { method: 'POST', body: JSON.stringify(buildPayload(event)), keepalive: true });
      } catch (_) {
        return Promise.resolve(false);
      }
      return Promise.resolve(request).then(
        async (response) => {
          if (config.debug && response && typeof response.json === 'function') {
            try {
              const result = await response.json();
              logger.info('[EnvVars analytics]', event.name, result.validationMessages);
            } catch (_) {
              /* debug output only */
            }
          }
          return true;
        },
        () => false
      );
    }

    /** Sends one event. Resolves true if a request was made. Never throws. */
    function track(name, params) {
      if (!configured) return Promise.resolve(false);
      const event = sanitizeEvent(name, params);
      if (!event) {
        logger.warn('[EnvVars analytics] dropped unknown event:', name);
        return Promise.resolve(false);
      }
      if (!state) {
        if (queue.length >= MAX_QUEUE) return Promise.resolve(false);
        return new Promise((resolve) => {
          queue.push({ event, resolve });
          init();
        });
      }
      return send(event);
    }

    async function isEnabled() {
      await init();
      return state.enabled;
    }

    /** Saves the user's choice. Turning analytics off deletes the install ID and session. */
    async function setEnabled(value) {
      await init();
      const enabled = value === true;
      if (enabled) {
        const update = { [STORAGE_KEYS.enabled]: true };
        if (configured && !state.clientId) {
          state.clientId = newClientId();
          update[STORAGE_KEYS.clientId] = state.clientId;
        }
        await storage.local.set(update);
      } else {
        state.clientId = undefined;
        state.session = undefined;
        await storage.local.set({ [STORAGE_KEYS.enabled]: false });
        await storage.local.remove(STORAGE_KEYS.clientId);
        if (storage.session) await storage.session.remove(STORAGE_KEYS.session);
      }
      state.enabled = enabled;
    }

    return {
      init,
      track,
      isEnabled,
      setEnabled,
      isConfigured: () => configured,
    };
  }

  const api = {
    createAnalytics,
    sanitizeEvent,
    isConfigured,
    classifyScanError,
    detectFramework,
    EVENT_SCHEMA,
    STORAGE_KEYS,
    ENDPOINT,
    DEBUG_ENDPOINT,
    SESSION_TIMEOUT_MS,
  };

  // In the extension (popup or service worker), expose a ready-to-use instance.
  if (typeof chrome !== 'undefined' && chrome.storage && chrome.runtime && chrome.runtime.getManifest) {
    root.EnvVarsAnalytics = Object.assign(
      createAnalytics({
        config: root.ENVVARS_ANALYTICS_CONFIG || {},
        storage: { local: chrome.storage.local, session: chrome.storage.session },
        fetch: (...args) => root.fetch(...args),
        extensionVersion: chrome.runtime.getManifest().version,
        randomInt: () => root.crypto.getRandomValues(new Uint32Array(1))[0],
      }),
      { classifyScanError, detectFramework }
    );
  }

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
