(() => {
  const LOG_PREFIX = "[CorrectorMVP]";
  const DEBOUNCE_MS = 900;
  const BACKOFF_MS = 5000;
  const MAX_TEXT_LENGTH = 5000;
  const DEFAULT_LANGUAGE = "es-ES";
  const SUPPORTED_LANGUAGES = new Set(["es-ES", "ca", "en-US"]);
  const LANGUAGE_STORAGE_PREFIX = "correctormvp.language.";
  const LANGUAGE_MODE_AUTO = "auto";
  const DEBUG = globalThis.DEBUG === true;
  const EDITABLE_SELECTOR =
    "textarea, input[type='text'], input[type='search'], input[type='email'], input[type='url'], input[type='tel'], [contenteditable='true'], [contenteditable=''], [contenteditable='plaintext-only'], [role='textbox']";
  const PANEL_STYLES = `
    .correctormvp-badge {
      position: fixed;
      top: 0;
      left: 0;
      z-index: 2147483647;
      box-sizing: border-box;
      min-width: 24px;
      height: 24px;
      padding: 0 7px;
      border: 1px solid #d4dbe5;
      border-radius: 999px;
      background: #7b8796;
      box-shadow: 0 8px 20px rgba(0, 22, 56, 0.18);
      color: #ffffff;
      font: 700 12px/22px "Segoe UI", Tahoma, sans-serif;
      text-align: center;
      cursor: pointer;
      pointer-events: auto;
      user-select: none;
    }

    .correctormvp-badge[data-state="error"] {
      background: #d62828;
      border-color: #b61d1d;
    }

    .correctormvp-badge[data-state="hidden"] {
      display: none;
    }

    .correctormvp-panel {
      position: fixed;
      z-index: 2147483647;
      box-sizing: border-box;
      width: min(420px, calc(100vw - 16px));
      max-height: min(50vh, 360px);
      overflow: auto;
      padding: 10px;
      border: 1px solid #d4dbe5;
      border-radius: 10px;
      background: #ffffff;
      box-shadow: 0 12px 30px rgba(0, 22, 56, 0.15);
      color: #122034;
      font: 13px/1.35 "Segoe UI", Tahoma, sans-serif;
      pointer-events: auto;
      display: none;
    }

    .correctormvp-panel[data-open="true"] {
      display: block;
    }

    .correctormvp-panel-title {
      margin: 0 0 8px;
      font-weight: 700;
    }

    .correctormvp-panel-info {
      margin: 0 0 8px;
      color: #304055;
    }

    .correctormvp-language {
      margin: 0 0 10px;
      padding: 8px;
      border: 1px solid #e1e8f0;
      border-radius: 8px;
      background: #f8fbff;
    }

    .correctormvp-language-label {
      display: block;
      margin: 0 0 6px;
      font-weight: 700;
      color: #17345c;
    }

    .correctormvp-language-select {
      width: 100%;
      border: 1px solid #c9d7e8;
      border-radius: 8px;
      background: #ffffff;
      color: #17345c;
      font: 13px/1.2 "Segoe UI", Tahoma, sans-serif;
      padding: 7px 8px;
    }

    .correctormvp-language-meta {
      margin-top: 6px;
      color: #50637a;
      font-size: 12px;
    }

    .correctormvp-list {
      margin: 0;
      padding: 0;
      list-style: none;
      display: flex;
      flex-direction: column;
      gap: 8px;
    }

    .correctormvp-item {
      border: 1px solid #e1e8f0;
      border-radius: 8px;
      padding: 8px;
      background: #f8fbff;
    }

    .correctormvp-fragment {
      margin-bottom: 4px;
      font-weight: 600;
      color: #11223b;
    }

    .correctormvp-message {
      margin-bottom: 4px;
      color: #2c3d51;
    }

    .correctormvp-suggestions {
      margin-bottom: 6px;
      color: #40556e;
    }

    .correctormvp-replacements {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      margin-top: 6px;
    }

    .correctormvp-replacement-btn {
      border: 1px solid #c9d7e8;
      border-radius: 999px;
      background: #ffffff;
      color: #17345c;
      font: 600 12px/1 "Segoe UI", Tahoma, sans-serif;
      padding: 7px 10px;
      cursor: pointer;
    }

    .correctormvp-replacement-btn:hover {
      background: #eef5ff;
    }

    .correctormvp-snippet {
      margin-bottom: 6px;
      padding: 6px 8px;
      border-radius: 6px;
      background: #ffffff;
      color: #1b3049;
      font-family: Consolas, "Courier New", monospace;
      word-break: break-word;
    }

    .correctormvp-snippet-hit {
      color: #c1121f;
      font-weight: 700;
      background: rgba(214, 40, 40, 0.1);
      border-radius: 3px;
    }
  `;

  const ALLOWED_INPUT_TYPES = new Set(["text", "search", "email", "url", "tel"]);

  let activeEditable = null;
  let retryTimer = null;
  let overlayHostEl = null;
  let panelEl = null;
  let badgeEl = null;
  let panelAnchorEl = null;
  let panelOpen = false;
  let backendBackoffUntil = 0;
  let requestCounter = 0;
  let observer = null;
  let resizeObserver = null;
  let currentText = "";
  let currentMatches = [];
  let panelNotice = "";
  let currentLanguageMode = LANGUAGE_MODE_AUTO;
  let lastResolvedLanguage = DEFAULT_LANGUAGE;
  let storedDomainLanguage = null;
  let languageLoadPromise = null;
  const editorState = new WeakMap();
  const debounceTimers = new WeakMap();
  const warnedErrorTypes = new Set();

  function log(...args) {
    console.log(LOG_PREFIX, ...args);
  }

  function warn(...args) {
    console.warn(LOG_PREFIX, ...args);
  }

  function errorLog(...args) {
    console.error(LOG_PREFIX, ...args);
  }

  function warnOnce(type, ...args) {
    if (warnedErrorTypes.has(type)) {
      return;
    }
    warnedErrorTypes.add(type);
    warn(...args);
  }

  function getFrameContext() {
    try {
      return {
        url: window.location.href,
        hostname: window.location.hostname,
        inIframe: window !== window.top
      };
    } catch (error) {
      warnOnce("frame-context", "No se pudo resolver el contexto del frame:", error);
      return {
        url: "",
        hostname: "",
        inIframe: true
      };
    }
  }

  function getDomainStorageKey() {
    const hostname = window.location.hostname || "unknown";
    return `${LANGUAGE_STORAGE_PREFIX}${hostname}`;
  }

  function getLanguageLabel(language) {
    if (language === "ca") {
      return "Catal\u00E0";
    }
    if (language === "en-US") {
      return "English";
    }
    return "Espa\u00F1ol";
  }

  function getEditorType(field) {
    if (field instanceof HTMLTextAreaElement) {
      return "textarea";
    }
    if (field instanceof HTMLInputElement) {
      return "input";
    }
    if (field instanceof HTMLElement && field.getAttribute("role") === "textbox") {
      return field.isContentEditable ? "contenteditable" : "role=textbox";
    }
    if (field instanceof HTMLElement && field.isContentEditable) {
      return "contenteditable";
    }
    return "unknown";
  }

  function getEventTargetElement(event) {
    if (event && typeof event.composedPath === "function") {
      for (const node of event.composedPath()) {
        if (node instanceof Element) {
          return node;
        }
      }
    }
    return event && event.target instanceof Element ? event.target : null;
  }

  function getDeepActiveElement(root = document) {
    let active = root && "activeElement" in root ? root.activeElement : null;
    while (active && active.shadowRoot && active.shadowRoot.activeElement) {
      active = active.shadowRoot.activeElement;
    }
    return active instanceof Element ? active : null;
  }

  function isAllowedInput(inputEl) {
    if (!(inputEl instanceof HTMLInputElement)) {
      return false;
    }
    return ALLOWED_INPUT_TYPES.has((inputEl.type || "").toLowerCase());
  }

  function getEditableHost(element) {
    if (!(element instanceof HTMLElement) || !element.isContentEditable) {
      return null;
    }
    let current = element;
    while (current.parentElement && current.parentElement.isContentEditable) {
      current = current.parentElement;
    }
    return current;
  }

  function isRoleTextbox(element) {
    return element instanceof HTMLElement && element.getAttribute("role") === "textbox";
  }

  function resolveSupportedField(target) {
    if (!(target instanceof Element)) {
      return null;
    }

    if (target instanceof HTMLTextAreaElement) {
      return target;
    }

    if (target instanceof HTMLInputElement && isAllowedInput(target)) {
      return target;
    }

    if (isRoleTextbox(target)) {
      return target;
    }

    if (target instanceof HTMLElement && target.isContentEditable) {
      return getEditableHost(target);
    }

    const editable = target.closest(EDITABLE_SELECTOR);
    if (editable instanceof HTMLElement || editable instanceof HTMLTextAreaElement || editable instanceof HTMLInputElement) {
      return resolveSupportedField(editable);
    }

    return null;
  }

  function findSupportedFieldFromElement(element) {
    let current = element;
    while (current instanceof Element) {
      const resolved = resolveSupportedField(current);
      if (resolved) {
        return resolved;
      }
      current = current.parentElement;
    }
    return null;
  }

  function getEditableFromEvent(event) {
    try {
      if (event && typeof event.composedPath === "function") {
        for (const node of event.composedPath()) {
          if (!(node instanceof Element)) {
            continue;
          }
          const resolved = resolveSupportedField(node);
          if (resolved) {
            return resolved;
          }
        }
      }

      const targetElement = getEventTargetElement(event);
      if (targetElement) {
        const closestEditable = targetElement.closest(EDITABLE_SELECTOR);
        const resolvedClosest = resolveSupportedField(closestEditable || targetElement);
        if (resolvedClosest) {
          return resolvedClosest;
        }
      }

      const activeElement = getDeepActiveElement();
      if (activeElement) {
        const activeClosest = activeElement.closest(EDITABLE_SELECTOR);
        const resolvedActive = resolveSupportedField(activeClosest || activeElement);
        if (resolvedActive) {
          return resolvedActive;
        }
      }
    } catch (error) {
      warnOnce("get-editable-from-event", "No se pudo resolver el editor activo:", error);
    }

    return null;
  }

  function isInputLike(field) {
    return field instanceof HTMLTextAreaElement || field instanceof HTMLInputElement;
  }

  function isContentEditableField(field) {
    return (
      field instanceof HTMLElement &&
      !isInputLike(field) &&
      (field.isContentEditable || isRoleTextbox(field))
    );
  }

  function getFieldText(field) {
    if (isInputLike(field)) {
      return field.value || "";
    }
    if (isContentEditableField(field)) {
      const visibleText =
        typeof field.innerText === "string" && field.innerText.length > 0
          ? field.innerText
          : field.textContent || "";
      return visibleText.replace(/\u00a0/g, " ");
    }
    return "";
  }

  function clearDebounceTimer(field) {
    if (!(field instanceof Element)) {
      return;
    }
    const timerId = debounceTimers.get(field);
    if (timerId) {
      clearTimeout(timerId);
      debounceTimers.delete(field);
    }
  }

  function clearRetryTimer() {
    if (retryTimer) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
  }

  function eventHitsOverlay(event) {
    if (!overlayHostEl || !event || typeof event.composedPath !== "function") {
      return false;
    }
    return event.composedPath().includes(overlayHostEl);
  }

  function clearPanelContent() {
    if (panelEl) {
      panelEl.textContent = "";
    }
  }

  function createPanelTitle(text) {
    const title = document.createElement("div");
    title.className = "correctormvp-panel-title";
    title.textContent = text;
    return title;
  }

  function createPanelInfo(text) {
    const info = document.createElement("div");
    info.className = "correctormvp-panel-info";
    info.textContent = text;
    return info;
  }

  function createLanguageControls() {
    const wrapper = document.createElement("div");
    wrapper.className = "correctormvp-language";

    const label = document.createElement("label");
    label.className = "correctormvp-language-label";
    label.textContent = "Idioma";
    wrapper.appendChild(label);

    const select = document.createElement("select");
    select.className = "correctormvp-language-select";
    [
      { value: LANGUAGE_MODE_AUTO, label: "Auto" },
      { value: "es-ES", label: "Espa\u00F1ol" },
      { value: "ca", label: "Catal\u00E0" },
      { value: "en-US", label: "English" }
    ].forEach((optionDef) => {
      const option = document.createElement("option");
      option.value = optionDef.value;
      option.textContent = optionDef.label;
      option.selected = currentLanguageMode === optionDef.value;
      select.appendChild(option);
    });

    select.addEventListener("change", async (event) => {
      const nextValue =
        event.target instanceof HTMLSelectElement ? event.target.value : LANGUAGE_MODE_AUTO;
      await handleLanguageModeChange(nextValue);
    });
    wrapper.appendChild(select);

    const meta = document.createElement("div");
    meta.className = "correctormvp-language-meta";
    meta.textContent =
      currentLanguageMode === LANGUAGE_MODE_AUTO
        ? `Auto activo. Enviando: ${getLanguageLabel(lastResolvedLanguage)} (${lastResolvedLanguage})`
        : `Fijado manualmente: ${getLanguageLabel(currentLanguageMode)} (${currentLanguageMode})`;
    wrapper.appendChild(meta);

    return wrapper;
  }

  async function getStoredLanguageForDomain() {
    if (!chrome.storage || !chrome.storage.local) {
      return null;
    }

    return new Promise((resolve) => {
      try {
        chrome.storage.local.get([getDomainStorageKey()], (result) => {
          if (chrome.runtime && chrome.runtime.lastError) {
            warn("No se pudo leer idioma desde storage:", chrome.runtime.lastError.message);
            resolve(null);
            return;
          }

          const value = result ? result[getDomainStorageKey()] : null;
          resolve(SUPPORTED_LANGUAGES.has(value) ? value : null);
        });
      } catch (error) {
        warn("Error leyendo storage de idioma:", error);
        resolve(null);
      }
    });
  }

  async function persistLanguageMode(mode) {
    if (!chrome.storage || !chrome.storage.local) {
      return;
    }

    const key = getDomainStorageKey();
    try {
      if (mode === LANGUAGE_MODE_AUTO) {
        await new Promise((resolve) => {
          chrome.storage.local.remove([key], () => resolve());
        });
        storedDomainLanguage = null;
        return;
      }

      await new Promise((resolve) => {
        chrome.storage.local.set({ [key]: mode }, () => resolve());
      });
      storedDomainLanguage = mode;
    } catch (error) {
      warn("No se pudo persistir idioma por dominio:", error);
    }
  }

  async function loadLanguageMode() {
    storedDomainLanguage = await getStoredLanguageForDomain();
    currentLanguageMode = storedDomainLanguage || LANGUAGE_MODE_AUTO;
    log("Idioma cargado para dominio", {
      hostname: window.location.hostname,
      storedDomainLanguage,
      currentLanguageMode
    });
  }

  function countMatches(text, patterns) {
    const normalizedText = text.toLowerCase();
    let count = 0;
    patterns.forEach((pattern) => {
      if (normalizedText.includes(pattern)) {
        count += 1;
      }
    });
    return count;
  }

  function countAccents(text) {
    const matches = text.match(/[\u00E1\u00E9\u00ED\u00F3\u00FA\u00E0\u00E8\u00EC\u00F2\u00F9\u00E4\u00EB\u00EF\u00F6\u00FC]/gi);
    return matches ? matches.length : 0;
  }

  function detectLanguageAuto(text) {
    const sample = (text || "").slice(0, MAX_TEXT_LENGTH).toLowerCase();
    const catalanHits = countMatches(sample, [
      " per ",
      " per\u00F2",
      " aix\u00F2",
      " tamb\u00E9",
      " bon dia",
      " si us plau"
    ]);
    const spanishHits = countMatches(sample, [
      " que ",
      " para ",
      " como ",
      " est\u00E1",
      " tambi\u00E9n"
    ]);
    const englishHits = countMatches(sample, [
      " the ",
      " and ",
      " with ",
      " this ",
      " that ",
      " you "
    ]);
    const accentCount = countAccents(sample);
    const hasCatalanMiddleDot = sample.includes("\u00B7");
    const hasEnye = sample.includes("\u00F1");

    if (hasCatalanMiddleDot || catalanHits >= 2) {
      return { language: "ca", confidence: "high", reason: "catalan-heuristic" };
    }

    if (hasEnye || (spanishHits >= 2 && accentCount >= 1)) {
      return { language: "es-ES", confidence: "high", reason: "spanish-heuristic" };
    }

    if (englishHits >= 2 && accentCount === 0) {
      return { language: "en-US", confidence: "high", reason: "english-heuristic" };
    }

    const fallbackLanguage = storedDomainLanguage || lastResolvedLanguage || DEFAULT_LANGUAGE;
    return { language: fallbackLanguage, confidence: "low", reason: "fallback-domain-or-default" };
  }

  function resolveLanguageForText(text) {
    if (currentLanguageMode !== LANGUAGE_MODE_AUTO && SUPPORTED_LANGUAGES.has(currentLanguageMode)) {
      lastResolvedLanguage = currentLanguageMode;
      return currentLanguageMode;
    }

    const detection = detectLanguageAuto(text);
    lastResolvedLanguage = detection.language;
    if (DEBUG) {
      log("DEBUG idioma auto", detection);
    }
    return detection.language;
  }

  async function handleLanguageModeChange(nextMode) {
    currentLanguageMode =
      nextMode === LANGUAGE_MODE_AUTO || SUPPORTED_LANGUAGES.has(nextMode)
        ? nextMode
        : LANGUAGE_MODE_AUTO;

    await persistLanguageMode(currentLanguageMode);
    log("Idioma actualizado", {
      hostname: window.location.hostname,
      mode: currentLanguageMode
    });

    renderResultsPanel();

    if (activeEditable && activeEditable.isConnected) {
      await runCheck(activeEditable, { trigger: "language-change" });
      togglePanel(true);
    }
  }

  function observeAnchorSize(anchorEl) {
    if (!("ResizeObserver" in window)) {
      return;
    }

    if (!resizeObserver) {
      resizeObserver = new ResizeObserver(() => {
        positionOverlay();
      });
    } else {
      resizeObserver.disconnect();
    }

    if (anchorEl instanceof Element) {
      resizeObserver.observe(anchorEl);
    }
  }

  function removeOverlay() {
    panelOpen = false;
    panelEl = null;
    badgeEl = null;
    if (overlayHostEl) {
      overlayHostEl.remove();
      overlayHostEl = null;
    }
    if (resizeObserver) {
      resizeObserver.disconnect();
    }
    if (panelAnchorEl) {
      window.removeEventListener("scroll", handleViewportChange, true);
      window.removeEventListener("resize", handleViewportChange, true);
      panelAnchorEl = null;
    }
  }

  function handleViewportChange() {
    positionOverlay();
  }

  function ensureOverlay(anchorEl) {
    if (!overlayHostEl || !panelEl || !badgeEl) {
      overlayHostEl = document.createElement("div");
      overlayHostEl.dataset.correctormvpOverlay = "1";
      overlayHostEl.style.all = "initial";
      overlayHostEl.style.position = "fixed";
      overlayHostEl.style.left = "0";
      overlayHostEl.style.top = "0";
      overlayHostEl.style.zIndex = "2147483647";
      overlayHostEl.style.pointerEvents = "none";
      overlayHostEl.style.width = "0";
      overlayHostEl.style.height = "0";

      const shadowRoot = overlayHostEl.attachShadow({ mode: "open" });
      shadowRoot.innerHTML =
        `<style>${PANEL_STYLES}</style>` +
        `<button class="correctormvp-badge" type="button" data-state="hidden" aria-label="Mostrar errores">0</button>` +
        `<div class="correctormvp-panel" role="status" data-open="false"></div>`;

      badgeEl = shadowRoot.querySelector(".correctormvp-badge");
      panelEl = shadowRoot.querySelector(".correctormvp-panel");
      badgeEl.addEventListener("click", () => {
        togglePanel();
      });

      const mountTarget = document.body || document.documentElement;
      mountTarget.appendChild(overlayHostEl);
      window.addEventListener("scroll", handleViewportChange, true);
      window.addEventListener("resize", handleViewportChange, true);
    }

    panelAnchorEl = anchorEl;
    observeAnchorSize(anchorEl);
    positionOverlay();
  }

  function setBadgeCount(count) {
    if (!badgeEl) {
      return;
    }

    if (typeof count !== "number") {
      badgeEl.dataset.state = "hidden";
      badgeEl.textContent = "0";
      badgeEl.setAttribute("aria-label", "Sin resultados");
      return;
    }

    const safeCount = Math.max(0, count);
    badgeEl.dataset.state = safeCount > 0 ? "error" : "empty";
    badgeEl.textContent = String(safeCount);
    badgeEl.setAttribute(
      "aria-label",
      safeCount > 0 ? `${safeCount} errores detectados` : "Sin errores detectados"
    );
  }

  function togglePanel(forceOpen) {
    if (!panelEl) {
      return;
    }
    panelOpen = typeof forceOpen === "boolean" ? forceOpen : !panelOpen;
    panelEl.dataset.open = panelOpen ? "true" : "false";
    positionOverlay();
  }

  function positionOverlay() {
    if (!panelAnchorEl || !panelAnchorEl.isConnected || !badgeEl || !panelEl) {
      return;
    }

    const rect = panelAnchorEl.getBoundingClientRect();
    const badgeWidth = badgeEl.offsetWidth || 24;
    const badgeHeight = badgeEl.offsetHeight || 24;
    const badgeLeft = Math.min(window.innerWidth - badgeWidth - 8, Math.max(8, rect.right - badgeWidth));
    const badgeTop = Math.max(8, Math.min(window.innerHeight - badgeHeight - 8, rect.top + 4));

    badgeEl.style.left = `${Math.round(badgeLeft)}px`;
    badgeEl.style.top = `${Math.round(badgeTop)}px`;

    if (!panelOpen) {
      return;
    }

    const maxWidth = Math.min(420, Math.max(260, window.innerWidth - 20));
    const defaultTop = rect.bottom + 8;
    const estimatedHeight = panelEl.offsetHeight || 220;
    const wouldOverflowBottom = defaultTop + estimatedHeight > window.innerHeight - 8;
    const top = wouldOverflowBottom
      ? Math.max(8, rect.top - estimatedHeight - 8)
      : defaultTop;
    const left = Math.min(window.innerWidth - maxWidth - 8, Math.max(8, rect.left));

    panelEl.style.maxWidth = `${maxWidth}px`;
    panelEl.style.left = `${Math.round(left)}px`;
    panelEl.style.top = `${Math.round(top)}px`;
  }

  function resetOverlayForField(field) {
    ensureOverlay(field);
    currentText = "";
    currentMatches = [];
    panelNotice = "";
    clearPanelContent();
    setBadgeCount(null);
    togglePanel(false);
  }

  function setPanelNotice(message) {
    panelNotice = typeof message === "string" ? message : "";
  }

  function createSnippet(match, text) {
    const snippet = document.createElement("div");
    snippet.className = "correctormvp-snippet";

    const offset = Number(match.offset);
    const length = Number(match.length);
    if (!Number.isFinite(offset) || !Number.isFinite(length) || offset < 0 || length <= 0) {
      snippet.textContent = "(sin contexto)";
      return snippet;
    }

    const start = Math.max(0, offset - 20);
    const end = Math.min(text.length, offset + length + 20);
    const before = text.slice(start, offset);
    const hit = text.slice(offset, offset + length);
    const after = text.slice(offset + length, end);

    if (start > 0) {
      snippet.appendChild(document.createTextNode("..."));
    }
    snippet.appendChild(document.createTextNode(before));

    const hitEl = document.createElement("span");
    hitEl.className = "correctormvp-snippet-hit";
    hitEl.textContent = hit || "(vacio)";
    snippet.appendChild(hitEl);

    snippet.appendChild(document.createTextNode(after));
    if (end < text.length) {
      snippet.appendChild(document.createTextNode("..."));
    }

    return snippet;
  }

  function renderResultsPanel() {
    if (!panelEl) {
      return;
    }

    clearPanelContent();

    panelEl.appendChild(createLanguageControls());

    if (panelNotice) {
      panelEl.appendChild(createPanelInfo(panelNotice));
    }

    if (currentMatches.length === 0) {
      panelEl.appendChild(createPanelTitle("Sin errores detectados"));
      panelEl.appendChild(createPanelInfo("No se encontraron problemas en el texto actual."));
      positionOverlay();
      return;
    }

    panelEl.appendChild(
      createPanelTitle(`${currentMatches.length} posible(s) error(es) detectado(s)`)
    );

    const list = document.createElement("ul");
    list.className = "correctormvp-list";

    currentMatches.slice(0, 25).forEach((match, index) => {
      const item = document.createElement("li");
      item.className = "correctormvp-item";

      const title = document.createElement("div");
      title.className = "correctormvp-fragment";
      title.textContent = `${index + 1}. Contexto`;
      item.appendChild(title);

      item.appendChild(createSnippet(match, currentText));

      const messageEl = document.createElement("div");
      messageEl.className = "correctormvp-message";
      messageEl.textContent =
        typeof match.message === "string" && match.message.trim()
          ? match.message
          : "Sin detalle del error";
      item.appendChild(messageEl);

      const replacements = Array.isArray(match.replacements)
        ? match.replacements
            .map((replacement) =>
              replacement && typeof replacement.value === "string" ? replacement.value : ""
            )
            .filter(Boolean)
        : [];

      const suggestionsEl = document.createElement("div");
      suggestionsEl.className = "correctormvp-suggestions";
      suggestionsEl.textContent = replacements.length > 0 ? "Sugerencias:" : "Sin sugerencias";
      item.appendChild(suggestionsEl);

      if (replacements.length > 0) {
        const replacementsEl = document.createElement("div");
        replacementsEl.className = "correctormvp-replacements";

        replacements.slice(0, 3).forEach((replacement) => {
          const actionBtn = document.createElement("button");
          actionBtn.className = "correctormvp-replacement-btn";
          actionBtn.type = "button";
          actionBtn.textContent = replacement;
          actionBtn.addEventListener("click", async () => {
            await applySuggestion(panelAnchorEl, match, replacement, index);
          });
          replacementsEl.appendChild(actionBtn);
        });

        item.appendChild(replacementsEl);
      }

      list.appendChild(item);
    });

    panelEl.appendChild(list);
    positionOverlay();
  }

  function showBackendUnavailablePanel(field, remainingMs) {
    ensureOverlay(field);
    currentText = "";
    currentMatches = [];
    setPanelNotice("");
    clearPanelContent();
    setBadgeCount(null);
    panelEl.appendChild(createPanelTitle("Backend no disponible"));
    panelEl.appendChild(
      createPanelInfo(
        `Reintentando en ~${Math.max(1, Math.ceil(remainingMs / 1000))}s. Verifica FastAPI y LanguageTool.`
      )
    );
    togglePanel(true);
  }

  function sendCheckRequest(text, language) {
    return new Promise((resolve) => {
      try {
        if (!chrome.runtime || typeof chrome.runtime.sendMessage !== "function") {
          errorLog("chrome.runtime.sendMessage no disponible en este contexto.");
          resolve({
            ok: false,
            error: "RUNTIME_UNAVAILABLE",
            detail: "chrome.runtime.sendMessage no disponible"
          });
          return;
        }

        log("Enviando mensaje al background", {
          textLength: text.length,
          language
        });

        chrome.runtime.sendMessage(
          {
            type: "CORRECTOR_MVP_CHECK",
            payload: { text, language }
          },
          (response) => {
            if (chrome.runtime.lastError) {
              errorLog("Error enviando mensaje al background:", chrome.runtime.lastError.message);
              resolve({
                ok: false,
                error: "RUNTIME_ERROR",
                detail: chrome.runtime.lastError.message || "Runtime error"
              });
              return;
            }
            if (!response) {
              warn("Respuesta vacia del background.");
              resolve({ ok: false, error: "EMPTY_RESPONSE" });
              return;
            }
            log("Respuesta recibida del background", {
              ok: response.ok === true,
              matchCount:
                response &&
                response.data &&
                Array.isArray(response.data.matches)
                  ? response.data.matches.length
                  : null
            });
            resolve(response);
          }
        );
      } catch (error) {
        errorLog("Error lanzando sendMessage:", error);
        resolve({
          ok: false,
          error: "SENDMESSAGE_THROW",
          detail: error instanceof Error ? error.message : String(error)
        });
      }
    });
  }

  function saveEditorState(field, text, matches) {
    if (!(field instanceof Element)) {
      return;
    }
    editorState.set(field, {
      analyzedText: text,
      matches: Array.isArray(matches) ? matches : []
    });
  }

  function getEditorState(field) {
    return field instanceof Element ? editorState.get(field) || null : null;
  }

  function dispatchEditorEvents(field) {
    field.dispatchEvent(new Event("input", { bubbles: true }));
    field.dispatchEvent(new Event("change", { bubbles: true }));
  }

  function adjustSelectionAfterReplace(start, end, replaceStart, replaceEnd, replacementLength) {
    const removedLength = replaceEnd - replaceStart;
    const delta = replacementLength - removedLength;

    function adjustPoint(point) {
      if (point <= replaceStart) {
        return point;
      }
      if (point >= replaceEnd) {
        return point + delta;
      }
      return replaceStart + replacementLength;
    }

    return {
      start: adjustPoint(start),
      end: adjustPoint(end)
    };
  }

  function applyReplacementToInputLike(field, match, replacement) {
    const value = field.value || "";
    const start = Number(match.offset);
    const length = Number(match.length);
    if (!Number.isFinite(start) || !Number.isFinite(length) || start < 0 || length < 0) {
      throw new Error("Rango invalido para aplicar en input/textarea.");
    }

    const end = Math.min(value.length, start + length);
    const selectionStart = typeof field.selectionStart === "number" ? field.selectionStart : end;
    const selectionEnd = typeof field.selectionEnd === "number" ? field.selectionEnd : end;
    const nextValue = value.slice(0, start) + replacement + value.slice(end);

    field.value = nextValue;

    const adjusted = adjustSelectionAfterReplace(
      selectionStart,
      selectionEnd,
      start,
      end,
      replacement.length
    );

    if (typeof field.setSelectionRange === "function") {
      field.setSelectionRange(adjusted.start, adjusted.end);
    }

    dispatchEditorEvents(field);
  }

  function getContentEditableTextNodes(rootEl) {
    const walker = document.createTreeWalker(rootEl, NodeFilter.SHOW_TEXT);
    const textNodes = [];
    let currentOffset = 0;
    let node;

    while ((node = walker.nextNode())) {
      const value = node.nodeValue || "";
      if (!value) {
        continue;
      }
      textNodes.push({
        node,
        start: currentOffset,
        end: currentOffset + value.length
      });
      currentOffset += value.length;
    }

    return textNodes;
  }

  function locateContentEditableRange(rootEl, start, end) {
    const textNodes = getContentEditableTextNodes(rootEl);
    let startEntry = null;
    let endEntry = null;

    textNodes.forEach((entry) => {
      if (!startEntry && start >= entry.start && start <= entry.end) {
        startEntry = entry;
      }
      if (!endEntry && end >= entry.start && end <= entry.end) {
        endEntry = entry;
      }
    });

    if (!startEntry || !endEntry) {
      return null;
    }

    const range = document.createRange();
    range.setStart(startEntry.node, start - startEntry.start);
    range.setEnd(endEntry.node, end - endEntry.start);
    return range;
  }

  function applyReplacementToContentEditable(field, match, replacement) {
    const activeElement = document.activeElement;
    if (activeElement instanceof Element && field.contains(activeElement)) {
      setPanelNotice("Haz click fuera para aplicar en este editor.");
      renderResultsPanel();
      return false;
    }

    const text = getFieldText(field);
    const start = Number(match.offset);
    const length = Number(match.length);
    if (!Number.isFinite(start) || !Number.isFinite(length) || start < 0 || length < 0) {
      throw new Error("Rango invalido para aplicar en contenteditable.");
    }

    const end = Math.min(text.length, start + length);
    const range = locateContentEditableRange(field, start, end);

    if (range) {
      range.deleteContents();
      range.insertNode(document.createTextNode(replacement));
      dispatchEditorEvents(field);
      return true;
    }

    field.textContent = text.slice(0, start) + replacement + text.slice(end);
    setPanelNotice("MVP: se pierde formato al aplicar esta correccion.");
    dispatchEditorEvents(field);
    return true;
  }

  function resolveMatchAfterRefresh(previousMatch, fallbackIndex, refreshedMatches) {
    if (!Array.isArray(refreshedMatches) || refreshedMatches.length === 0) {
      return null;
    }

    const byMessage = refreshedMatches.find(
      (candidate) =>
        candidate &&
        previousMatch &&
        candidate.message === previousMatch.message &&
        candidate.length === previousMatch.length
    );
    if (byMessage) {
      return byMessage;
    }

    return refreshedMatches[fallbackIndex] || refreshedMatches[0] || null;
  }

  async function applySuggestion(field, match, replacement, matchIndex) {
    if (!field || !field.isConnected) {
      return;
    }

    const liveText = getFieldText(field).slice(0, MAX_TEXT_LENGTH);
    const savedState = getEditorState(field);
    let targetMatch = match;

    if (!savedState || savedState.analyzedText !== liveText) {
      log("Texto cambio desde el ultimo analisis; reanalizando antes de aplicar.");
      setPanelNotice("Reanalizando antes de aplicar...");
      renderResultsPanel();
      await runCheck(field, { trigger: "apply-refresh" });

      const refreshedState = getEditorState(field);
      targetMatch = resolveMatchAfterRefresh(
        match,
        matchIndex,
        refreshedState ? refreshedState.matches : []
      );

      if (!targetMatch) {
        setPanelNotice("No se pudo reconciliar el error. Intenta de nuevo.");
        renderResultsPanel();
        return;
      }
    }

    log("Aplicando sugerencia", {
      editor: getEditorType(field),
      replacement,
      offset: targetMatch.offset,
      length: targetMatch.length
    });

    try {
      if (isInputLike(field)) {
        applyReplacementToInputLike(field, targetMatch, replacement);
      } else if (isContentEditableField(field)) {
        const applied = applyReplacementToContentEditable(field, targetMatch, replacement);
        if (!applied) {
          return;
        }
      } else {
        throw new Error("Tipo de editor no soportado para aplicar.");
      }

      if (!panelNotice || panelNotice === "Reanalizando antes de aplicar...") {
        setPanelNotice("");
      }
      await runCheck(field, { trigger: "apply" });
      togglePanel(true);
    } catch (error) {
      errorLog("Error aplicando sugerencia:", error);
      setPanelNotice(
        error instanceof Error ? error.message : "No se pudo aplicar la sugerencia."
      );
      renderResultsPanel();
    }
  }

  function scheduleRetry(field) {
    clearRetryTimer();
    const waitMs = Math.max(backendBackoffUntil - Date.now(), 0) + 50;
    retryTimer = setTimeout(() => {
      if (!field || !field.isConnected) {
        return;
      }

      if (Date.now() < backendBackoffUntil) {
        return;
      }

      if (isInputLike(field)) {
        if (activeEditable === field) {
          runCheck(field, { trigger: "retry" });
        }
        return;
      }

      if (isContentEditableField(field)) {
        const focusedInside =
          document.activeElement instanceof Element &&
          field.contains(document.activeElement);
        if (!focusedInside) {
          runCheck(field, { trigger: "retry-blur" });
        }
      }
    }, waitMs);
  }

  async function runCheck(field, options) {
    if (!field || !field.isConnected) {
      return;
    }

    if (languageLoadPromise) {
      await languageLoadPromise;
    }

    ensureOverlay(field);

    clearDebounceTimer(field);

    const text = getFieldText(field).slice(0, MAX_TEXT_LENGTH);
    const language = resolveLanguageForText(text);
    if (DEBUG) {
      const frameContext = getFrameContext();
      log("DEBUG editor event", {
        hostname: frameContext.hostname,
        inIframe: frameContext.inIframe,
        editor: getEditorType(field),
        textLength: text.length,
        trigger: options.trigger || "manual"
      });
    }

    if (text.trim().length < 2) {
      currentText = "";
      currentMatches = [];
      lastResolvedLanguage =
        currentLanguageMode === LANGUAGE_MODE_AUTO ? DEFAULT_LANGUAGE : currentLanguageMode;
      clearPanelContent();
      panelEl.appendChild(createLanguageControls());
      panelEl.appendChild(createPanelTitle("Sin texto para revisar"));
      setBadgeCount(0);
      if (panelOpen) {
        positionOverlay();
      }
      return;
    }

    const now = Date.now();
    if (now < backendBackoffUntil) {
      showBackendUnavailablePanel(field, backendBackoffUntil - now);
      scheduleRetry(field);
      return;
    }

    const requestId = ++requestCounter;
    log(
      `Enviando revision (${text.length} chars, trigger=${options.trigger || "manual"}, editor=${getEditorType(field)}, language=${language})`
    );

    const response = await sendCheckRequest(text, language);
    if (requestId !== requestCounter) {
      log("Respuesta obsoleta descartada.");
      return;
    }

    if (!response.ok) {
      backendBackoffUntil = Date.now() + BACKOFF_MS;
      warn("Fallo en messaging/backend:", response.error || response.detail || "sin detalle");
      showBackendUnavailablePanel(field, BACKOFF_MS);
      scheduleRetry(field);
      return;
    }

    backendBackoffUntil = 0;
    clearRetryTimer();

    const matches =
      response.data && Array.isArray(response.data.matches) ? response.data.matches : [];

    currentText = text;
    currentMatches = matches;
    saveEditorState(field, text, matches);
    setBadgeCount(matches.length);
    renderResultsPanel();

    if (DEBUG) {
      log("DEBUG resultado", {
        count: matches.length,
        firstErrors: matches.slice(0, 3).map((match) => ({
          message: match && match.message,
          offset: match && match.offset,
          length: match && match.length
        }))
      });
    }
  }

  function scheduleDebouncedCheck(field, trigger) {
    if (!(field instanceof Element)) {
      return;
    }

    clearDebounceTimer(field);
    const timerId = setTimeout(() => {
      debounceTimers.delete(field);
      runCheck(field, { trigger });
    }, DEBOUNCE_MS);
    debounceTimers.set(field, timerId);
  }

  function handleFocusIn(event) {
    let field = null;
    try {
      field = getEditableFromEvent(event);
    } catch (error) {
      warnOnce("handle-focusin", "Error procesando focusin:", error);
    }

    if (!field) {
      const targetNode = event.target instanceof Node ? event.target : null;
      if ((!targetNode || !panelEl || !panelEl.contains(targetNode)) && !eventHitsOverlay(event)) {
        clearDebounceTimer(activeEditable);
        activeEditable = null;
      }
      return;
    }

    const previousEditable = activeEditable;
    const changedField = activeEditable !== field;
    activeEditable = field;

    if (changedField) {
      clearDebounceTimer(previousEditable);
      resetOverlayForField(field);
    } else {
      ensureOverlay(field);
      positionOverlay();
    }

    if (DEBUG) {
      const frameContext = getFrameContext();
      log("DEBUG focus editor", {
        hostname: frameContext.hostname,
        inIframe: frameContext.inIframe,
        editor: getEditorType(field)
      });
    }
  }

  function handleEditingEvent(event) {
    try {
      const field = getEditableFromEvent(event);
      if (!field) {
        return;
      }

      activeEditable = field;
      ensureOverlay(field);

      if (DEBUG) {
        const frameContext = getFrameContext();
        log("DEBUG trigger editor", {
          hostname: frameContext.hostname,
          inIframe: frameContext.inIframe,
          editor: getEditorType(field),
          textLength: getFieldText(field).slice(0, MAX_TEXT_LENGTH).length,
          trigger: event.type
        });
      }

      scheduleDebouncedCheck(field, event.type);
    } catch (error) {
      warnOnce(`editing-event:${event.type}`, `Error procesando ${event.type}:`, error);
    }
  }

  function handleBlur(event) {
    let field = null;
    try {
      field = getEditableFromEvent(event);
    } catch (error) {
      warnOnce("handle-blur", "Error procesando blur:", error);
    }

    if (!field || !isContentEditableField(field)) {
      return;
    }

    clearDebounceTimer(field);
    setTimeout(() => {
      const focusedInside =
        document.activeElement instanceof Element &&
        field.contains(document.activeElement);
      if (!focusedInside) {
        runCheck(field, { trigger: "blur" });
      }
    }, 0);
  }

  function collectEditableElements(rootNode) {
    const editableElements = [];
    if (!(rootNode instanceof Element) && !(rootNode instanceof DocumentFragment)) {
      return editableElements;
    }

    if (rootNode instanceof Element) {
      const selfResolved = resolveSupportedField(rootNode);
      if (selfResolved) {
        editableElements.push(selfResolved);
      }
    }

    if ("querySelectorAll" in rootNode) {
      rootNode
        .querySelectorAll(EDITABLE_SELECTOR)
        .forEach((node) => {
          const resolved = resolveSupportedField(node);
          if (resolved && !editableElements.includes(resolved)) {
            editableElements.push(resolved);
          }
        });
    }

    return editableElements;
  }

  function startMutationObserver() {
    if (!(document.documentElement instanceof Element)) {
      warn("No se pudo iniciar MutationObserver: documentElement no disponible.");
      return;
    }

    if (observer) {
      observer.disconnect();
    }

    observer = new MutationObserver((mutations) => {
      try {
        mutations.forEach((mutation) => {
          mutation.addedNodes.forEach((node) => {
            const editables = collectEditableElements(node);
            if (DEBUG && editables.length > 0) {
              log(
                `DEBUG editores dinamicos: ${editables.length}`,
                editables.slice(0, 5).map((field) => getEditorType(field))
              );
            }
          });
        });

        if (activeEditable && !activeEditable.isConnected) {
          clearDebounceTimer(activeEditable);
          activeEditable = null;
          removeOverlay();
          return;
        }

        if (activeEditable && activeEditable.isConnected) {
          ensureOverlay(activeEditable);
          positionOverlay();
        }
      } catch (error) {
        warnOnce("mutation-observer", "Error observando cambios dinamicos:", error);
      }
    });

    observer.observe(document.documentElement, {
      childList: true,
      subtree: true
    });
  }

  function handleDocumentClick(event) {
    if (!panelEl || !panelOpen) {
      return;
    }
    if (eventHitsOverlay(event)) {
      return;
    }
    if (!(event.target instanceof Node)) {
      return;
    }
    if (panelAnchorEl && panelAnchorEl.contains(event.target)) {
      return;
    }
    togglePanel(false);
  }

  function init() {
    log("Inicializando content script", getFrameContext());
    document.addEventListener("focusin", handleFocusIn, true);
    document.addEventListener("beforeinput", handleEditingEvent, true);
    document.addEventListener("input", handleEditingEvent, true);
    document.addEventListener("paste", handleEditingEvent, true);
    document.addEventListener("compositionend", handleEditingEvent, true);
    document.addEventListener("keyup", handleEditingEvent, true);
    document.addEventListener("blur", handleBlur, true);
    document.addEventListener("click", handleDocumentClick, true);
    startMutationObserver();
    window.addEventListener("beforeunload", () => {
      removeOverlay();
      clearDebounceTimer(activeEditable);
      clearRetryTimer();
      if (observer) {
        observer.disconnect();
        observer = null;
      }
    });

    try {
      void document.documentElement;
    } catch (error) {
      errorLog("Error de permisos inicializando content script:", error);
    }

    languageLoadPromise = loadLanguageMode().catch((error) => {
      warn("No se pudo cargar idioma inicial:", error);
    });

    log("Content script activo.");
  }

  init();
})();
