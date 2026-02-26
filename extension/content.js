(() => {
  // Content script principal:
  // observa campos editables, consulta correcciones y muestra resultados en UI.
  const LOG_PREFIX = "[CorrectorMVP]";
  const DEBOUNCE_MS = 900;
  const BACKOFF_MS = 5000;
  const MAX_TEXT_LENGTH = 5000;
  const DEFAULT_LANGUAGE = "es-ES";

  // Tipos de <input> soportados por el MVP.
  const ALLOWED_INPUT_TYPES = new Set(["text", "search", "email", "url", "tel"]);

  // Estado en memoria del content script.
  let activeField = null;
  let debounceTimer = null;
  let retryTimer = null;
  let panelEl = null;
  let panelAnchorEl = null;
  let backendBackoffUntil = 0;
  let requestCounter = 0;

  // Helper de log informativo.
  function log(...args) {
    console.log(LOG_PREFIX, ...args);
  }

  // Helper de log de advertencia.
  function warn(...args) {
    console.warn(LOG_PREFIX, ...args);
  }

  // Valida que un input sea de un tipo permitido.
  function isAllowedInput(inputEl) {
    if (!(inputEl instanceof HTMLInputElement)) {
      return false;
    }
    const inputType = (inputEl.type || "").toLowerCase();
    return ALLOWED_INPUT_TYPES.has(inputType);
  }

  // Devuelve el contenedor contenteditable mas externo para evitar duplicados.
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

  // Resuelve si el target del evento es un campo compatible para revisar.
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

    if (target instanceof HTMLElement && target.isContentEditable) {
      return getEditableHost(target);
    }

    const editable = target.closest(
      "[contenteditable='true'], [contenteditable=''], [contenteditable='plaintext-only']"
    );
    if (editable instanceof HTMLElement && editable.isContentEditable) {
      return getEditableHost(editable);
    }

    return null;
  }

  // Indica si el campo usa value (input/textarea) en lugar de textContent.
  function isInputLike(field) {
    return field instanceof HTMLTextAreaElement || field instanceof HTMLInputElement;
  }

  // Indica si el campo es contenteditable real.
  function isContentEditableField(field) {
    return field instanceof HTMLElement && field.isContentEditable && !isInputLike(field);
  }

  // Extrae texto plano del campo segun su tipo.
  function getFieldText(field) {
    if (field instanceof HTMLTextAreaElement || field instanceof HTMLInputElement) {
      return field.value || "";
    }
    if (isContentEditableField(field)) {
      return field.textContent || "";
    }
    return "";
  }

  // Limpia timer del debounce de escritura.
  function clearDebounceTimer() {
    if (debounceTimer) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }
  }

  // Limpia timer de reintento tras fallo de backend.
  function clearRetryTimer() {
    if (retryTimer) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
  }

  // Elimina el panel flotante y listeners asociados de viewport.
  function removePanel() {
    if (panelEl) {
      panelEl.remove();
      panelEl = null;
    }
    if (panelAnchorEl) {
      window.removeEventListener("scroll", handleViewportChange, true);
      window.removeEventListener("resize", handleViewportChange, true);
      panelAnchorEl = null;
    }
  }

  // Reposiciona panel cuando cambia scroll/tamano de ventana.
  function handleViewportChange() {
    positionPanel();
  }

  // Crea el panel flotante si no existe y lo ancla al campo actual.
  function ensurePanel(anchorEl) {
    if (!panelEl) {
      panelEl = document.createElement("div");
      panelEl.className = "correctormvp-panel";
      panelEl.setAttribute("role", "status");
      document.documentElement.appendChild(panelEl);
      window.addEventListener("scroll", handleViewportChange, true);
      window.addEventListener("resize", handleViewportChange, true);
    }
    panelAnchorEl = anchorEl;
    positionPanel();
    return panelEl;
  }

  // Calcula posicion del panel evitando salir del viewport.
  function positionPanel() {
    if (!panelEl || !panelAnchorEl || !document.contains(panelAnchorEl)) {
      return;
    }
    const rect = panelAnchorEl.getBoundingClientRect();
    const maxWidth = Math.min(420, Math.max(260, window.innerWidth - 20));

    const defaultTop = rect.bottom + 8;
    const estimatedHeight = panelEl.offsetHeight || 220;
    const wouldOverflowBottom = defaultTop + estimatedHeight > window.innerHeight - 8;
    const top = wouldOverflowBottom
      ? Math.max(8, rect.top - estimatedHeight - 8)
      : defaultTop;

    const left = Math.min(
      window.innerWidth - maxWidth - 8,
      Math.max(8, rect.left)
    );

    panelEl.style.maxWidth = `${maxWidth}px`;
    panelEl.style.left = `${Math.round(left)}px`;
    panelEl.style.top = `${Math.round(top)}px`;
  }

  // Fabrica titulo para el panel.
  function createPanelTitle(text) {
    const title = document.createElement("div");
    title.className = "correctormvp-panel-title";
    title.textContent = text;
    return title;
  }

  // Fabrica texto informativo para el panel.
  function createPanelInfo(text, extraClass = "") {
    const info = document.createElement("div");
    info.className = `correctormvp-panel-info ${extraClass}`.trim();
    info.textContent = text;
    return info;
  }

  // Copia sugerencias al portapapeles si el navegador lo permite.
  async function copyToClipboard(text) {
    if (!text) {
      return false;
    }
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch (error) {
      warn("No se pudo copiar al portapapeles:", error);
      return false;
    }
  }

  // Muestra estado de backoff cuando backend no responde.
  function showBackendUnavailablePanel(field, remainingMs) {
    const panel = ensurePanel(field);
    panel.textContent = "";

    panel.appendChild(createPanelTitle("Backend no disponible"));
    const seconds = Math.max(1, Math.ceil(remainingMs / 1000));
    panel.appendChild(
      createPanelInfo(`Reintentando en ~${seconds}s. Verifica FastAPI y LanguageTool.`)
    );
  }

  // Renderiza lista de errores para input/textarea.
  function renderMatchesPanel(field, text, matches) {
    const panel = ensurePanel(field);
    panel.textContent = "";

    if (!Array.isArray(matches) || matches.length === 0) {
      panel.appendChild(createPanelTitle("Sin errores detectados"));
      panel.appendChild(createPanelInfo("No se encontraron problemas en el texto actual."));
      return;
    }

    panel.appendChild(
      createPanelTitle(`${matches.length} posible(s) error(es) detectado(s)`)
    );

    const list = document.createElement("ul");
    list.className = "correctormvp-list";

    matches.slice(0, 25).forEach((match, index) => {
      const item = document.createElement("li");
      item.className = "correctormvp-item";

      const rawOffset = Number(match.offset);
      const rawLength = Number(match.length);
      const hasValidRange =
        Number.isFinite(rawOffset) &&
        Number.isFinite(rawLength) &&
        rawOffset >= 0 &&
        rawLength > 0;

      const fragment = hasValidRange
        ? text.slice(rawOffset, rawOffset + rawLength).trim() || "(fragmento vacio)"
        : "(sin fragmento)";

      const replacements = Array.isArray(match.replacements)
        ? match.replacements
            .map((replacement) =>
              replacement && typeof replacement.value === "string"
                ? replacement.value
                : ""
            )
            .filter(Boolean)
        : [];

      const suggestionText =
        replacements.length > 0
          ? replacements.slice(0, 3).join(" | ")
          : "Sin sugerencias";

      const fragmentEl = document.createElement("div");
      fragmentEl.className = "correctormvp-fragment";
      fragmentEl.textContent = `${index + 1}. "${fragment}"`;
      item.appendChild(fragmentEl);

      const messageEl = document.createElement("div");
      messageEl.className = "correctormvp-message";
      messageEl.textContent =
        typeof match.message === "string" && match.message.trim()
          ? match.message
          : "Sin detalle del error";
      item.appendChild(messageEl);

      const suggestionsEl = document.createElement("div");
      suggestionsEl.className = "correctormvp-suggestions";
      suggestionsEl.textContent = `Sugerencias: ${suggestionText}`;
      item.appendChild(suggestionsEl);

      const statusEl = document.createElement("div");
      statusEl.className = "correctormvp-copy-status";
      item.appendChild(statusEl);

      const actionBtn = document.createElement("button");
      actionBtn.className = "correctormvp-copy-btn";
      actionBtn.type = "button";

      if (replacements.length > 0) {
        actionBtn.textContent = "Copiar 1ra sugerencia";
        actionBtn.addEventListener("click", async () => {
          const copied = await copyToClipboard(replacements[0]);
          statusEl.textContent = copied
            ? `Copiado: ${replacements[0]}`
            : `Sugerencia: ${replacements[0]}`;
        });
      } else {
        actionBtn.textContent = "Mostrar sugerencia";
        actionBtn.addEventListener("click", () => {
          statusEl.textContent = "No hay sugerencias para este error.";
        });
      }

      item.appendChild(actionBtn);
      list.appendChild(item);
    });

    panel.appendChild(list);
    positionPanel();
  }

  // Elimina marcas previas en contenteditable y restaura nodos de texto originales.
  function clearContentEditableHighlights(rootEl) {
    if (!rootEl || !(rootEl instanceof HTMLElement)) {
      return;
    }
    const marks = rootEl.querySelectorAll(
      "span.correctormvp-highlight[data-correctormvp='1']"
    );
    marks.forEach((mark) => {
      const parent = mark.parentNode;
      if (!parent) {
        return;
      }
      while (mark.firstChild) {
        parent.insertBefore(mark.firstChild, mark);
      }
      parent.removeChild(mark);
    });
    rootEl.normalize();
  }

  // Une rangos superpuestos para no generar marcas fragmentadas.
  function mergeSegments(segments, maxLength) {
    const clean = segments
      .map((seg) => ({
        start: Math.max(0, Math.min(maxLength, seg.start)),
        end: Math.max(0, Math.min(maxLength, seg.end))
      }))
      .filter((seg) => seg.end > seg.start)
      .sort((a, b) => a.start - b.start || a.end - b.end);

    if (clean.length === 0) {
      return [];
    }

    const merged = [clean[0]];
    for (let i = 1; i < clean.length; i += 1) {
      const current = clean[i];
      const last = merged[merged.length - 1];
      if (current.start <= last.end) {
        last.end = Math.max(last.end, current.end);
      } else {
        merged.push(current);
      }
    }
    return merged;
  }

  // Aplica subrayado ondulado sobre rangos detectados en contenteditable.
  function applyHighlightsToContentEditable(rootEl, matches) {
    clearContentEditableHighlights(rootEl);

    if (!Array.isArray(matches) || matches.length === 0) {
      return;
    }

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

    if (textNodes.length === 0) {
      return;
    }

    const nodeSegments = new Map();

    matches.forEach((match) => {
      const matchOffset = Number(match.offset);
      const matchLength = Number(match.length);
      if (
        !Number.isFinite(matchOffset) ||
        !Number.isFinite(matchLength) ||
        matchOffset < 0 ||
        matchLength <= 0
      ) {
        return;
      }

      const matchEnd = matchOffset + matchLength;
      textNodes.forEach((entry) => {
        const overlapStart = Math.max(matchOffset, entry.start);
        const overlapEnd = Math.min(matchEnd, entry.end);
        if (overlapEnd <= overlapStart) {
          return;
        }
        const localStart = overlapStart - entry.start;
        const localEnd = overlapEnd - entry.start;
        if (!nodeSegments.has(entry.node)) {
          nodeSegments.set(entry.node, []);
        }
        nodeSegments.get(entry.node).push({ start: localStart, end: localEnd });
      });
    });

    nodeSegments.forEach((segments, textNode) => {
      const value = textNode.nodeValue || "";
      const merged = mergeSegments(segments, value.length);
      if (merged.length === 0) {
        return;
      }

      const fragment = document.createDocumentFragment();
      let cursor = 0;

      merged.forEach((seg) => {
        if (seg.start > cursor) {
          fragment.appendChild(document.createTextNode(value.slice(cursor, seg.start)));
        }
        const mark = document.createElement("span");
        mark.className = "correctormvp-highlight";
        mark.dataset.correctormvp = "1";
        mark.textContent = value.slice(seg.start, seg.end);
        fragment.appendChild(mark);
        cursor = seg.end;
      });

      if (cursor < value.length) {
        fragment.appendChild(document.createTextNode(value.slice(cursor)));
      }

      if (textNode.parentNode) {
        textNode.parentNode.replaceChild(fragment, textNode);
      }
    });
  }

  // Envia request al service worker y normaliza errores de runtime.
  function sendCheckRequest(text, language) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(
          {
            type: "CORRECTOR_MVP_CHECK",
            payload: {
              text,
              language
            }
          },
          (response) => {
            if (chrome.runtime.lastError) {
              resolve({
                ok: false,
                error: chrome.runtime.lastError.message || "RUNTIME_ERROR"
              });
              return;
            }
            if (!response) {
              resolve({ ok: false, error: "EMPTY_RESPONSE" });
              return;
            }
            resolve(response);
          }
        );
      } catch (error) {
        resolve({ ok: false, error: String(error) });
      }
    });
  }

  // Programa reintento una vez termine el backoff.
  function scheduleRetry(field) {
    clearRetryTimer();
    const waitMs = Math.max(backendBackoffUntil - Date.now(), 0) + 50;
    retryTimer = setTimeout(() => {
      if (!field || !document.contains(field)) {
        return;
      }

      if (Date.now() < backendBackoffUntil) {
        return;
      }

      if (isInputLike(field)) {
        if (activeField !== field) {
          return;
        }
        runCheck(field, { trigger: "retry", allowHighlight: false });
        return;
      }

      if (isContentEditableField(field)) {
        const focusedInside =
          document.activeElement instanceof Element &&
          field.contains(document.activeElement);
        if (!focusedInside) {
          runCheck(field, { trigger: "retry-blur", allowHighlight: true });
        }
      }
    }, waitMs);
  }

  // Ejecuta revision de texto para el campo indicado.
  async function runCheck(field, options) {
    if (!field || !document.contains(field)) {
      return;
    }

    // Extrae texto y aplica limite maximo por solicitud.
    const rawText = getFieldText(field);
    const text = rawText.slice(0, MAX_TEXT_LENGTH);
    if (!text.trim()) {
      if (isInputLike(field)) {
        const panel = ensurePanel(field);
        panel.textContent = "";
        panel.appendChild(createPanelTitle("Sin texto para revisar"));
      } else if (isContentEditableField(field)) {
        clearContentEditableHighlights(field);
      }
      return;
    }

    const now = Date.now();
    // Si el backend esta en backoff, mostrar estado y reintentar luego.
    if (now < backendBackoffUntil) {
      if (isInputLike(field)) {
        showBackendUnavailablePanel(field, backendBackoffUntil - now);
      }
      scheduleRetry(field);
      return;
    }

    // Token incremental para descartar respuestas antiguas.
    const requestId = ++requestCounter;
    log(
      `Enviando revision (${text.length} chars, trigger=${options.trigger || "manual"})`
    );

    const response = await sendCheckRequest(text, DEFAULT_LANGUAGE);

    if (requestId !== requestCounter) {
      log("Respuesta obsoleta descartada.");
      return;
    }

    if (!response.ok) {
      // Ante error se activa backoff para evitar spam al backend.
      backendBackoffUntil = Date.now() + BACKOFF_MS;
      warn("Backend no disponible:", response.error || response.detail || "sin detalle");
      if (isInputLike(field)) {
        showBackendUnavailablePanel(field, BACKOFF_MS);
      }
      scheduleRetry(field);
      return;
    }

    backendBackoffUntil = 0;
    clearRetryTimer();

    // Formato defensivo de salida.
    const matches =
      response.data && Array.isArray(response.data.matches)
        ? response.data.matches
        : [];

    if (isInputLike(field)) {
      renderMatchesPanel(field, text, matches);
      return;
    }

    if (options.allowHighlight && isContentEditableField(field)) {
      applyHighlightsToContentEditable(field, matches);
      log(`Marcados ${matches.length} error(es) en contenteditable (blur).`);
    }
  }

  // Programa revision con debounce al escribir.
  function scheduleDebouncedCheck(field) {
    clearDebounceTimer();
    debounceTimer = setTimeout(() => {
      runCheck(field, { trigger: "debounce", allowHighlight: false });
    }, DEBOUNCE_MS);
  }

  // Detecta foco en campos soportados y actualiza estado activo.
  function handleFocusIn(event) {
    const field = resolveSupportedField(event.target);
    if (!field) {
      if (!(event.target instanceof Node) || !panelEl || !panelEl.contains(event.target)) {
        activeField = null;
        clearDebounceTimer();
      }
      return;
    }

    const changedField = activeField !== field;
    if (changedField) {
      clearDebounceTimer();
      if (panelAnchorEl && panelAnchorEl !== field) {
        removePanel();
      }
    }

    activeField = field;
    if (isContentEditableField(field)) {
      clearContentEditableHighlights(field);
      removePanel();
    }
    log("Campo activo:", field.tagName.toLowerCase());
  }

  // Maneja input y dispara debounce o limpieza de highlights.
  function handleInput(event) {
    const field = resolveSupportedField(event.target);
    if (!field) {
      return;
    }

    activeField = field;
    if (isInputLike(field)) {
      scheduleDebouncedCheck(field);
      return;
    }

    if (isContentEditableField(field)) {
      clearContentEditableHighlights(field);
    }
  }

  // En contenteditable revisa al perder foco para no alterar edicion activa.
  function handleBlur(event) {
    const field = resolveSupportedField(event.target);
    if (!field || !isContentEditableField(field)) {
      return;
    }

    clearDebounceTimer();
    setTimeout(() => {
      const focusedInside =
        document.activeElement instanceof Element &&
        field.contains(document.activeElement);
      if (focusedInside) {
        return;
      }
      runCheck(field, { trigger: "blur", allowHighlight: true });
    }, 0);
  }

  // Cierra panel si el click ocurre fuera del panel y del campo ancla.
  function handleDocumentClick(event) {
    if (!panelEl) {
      return;
    }
    if (!(event.target instanceof Node)) {
      return;
    }
    if (panelEl.contains(event.target)) {
      return;
    }
    if (panelAnchorEl && panelAnchorEl.contains(event.target)) {
      return;
    }
    if (activeField && activeField.contains(event.target)) {
      return;
    }
    removePanel();
  }

  // Inicializa listeners globales del content script.
  function init() {
    document.addEventListener("focusin", handleFocusIn, true);
    document.addEventListener("input", handleInput, true);
    document.addEventListener("blur", handleBlur, true);
    document.addEventListener("click", handleDocumentClick, true);
    window.addEventListener("beforeunload", () => {
      removePanel();
      clearDebounceTimer();
      clearRetryTimer();
    });
    log("Content script activo.");
  }

  init();
})();
