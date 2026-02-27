// Service worker de la extension:
// recibe solicitudes del content script y consulta el backend local.
const LOG_PREFIX = "[CorrectorMVP]";
const BACKEND_URL = "http://127.0.0.1:8000/check";
const MAX_TEXT_LENGTH = 5000;
const DEFAULT_LANGUAGE = "es-ES";

// Helper para logs informativos.
function log(...args) {
  console.log(LOG_PREFIX, ...args);
}

// Helper para logs de advertencia.
function warn(...args) {
  console.warn(LOG_PREFIX, ...args);
}

// Consulta el backend FastAPI y normaliza la respuesta para el content script.
async function checkWithBackend(text, language) {
  // Recorta texto por seguridad y aplica idioma por defecto.
  const payload = {
    text: text.slice(0, MAX_TEXT_LENGTH),
    language: language || DEFAULT_LANGUAGE
  };

  const response = await fetch(BACKEND_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json"
    },
    body: JSON.stringify(payload)
  });

  // Intenta parsear JSON aunque la respuesta sea error HTTP.
  let json = {};
  try {
    json = await response.json();
  } catch (error) {
    json = {};
  }

  // Si el backend devolvio error, convertirlo a excepcion legible.
  if (!response.ok) {
    const detail =
      typeof json.detail === "string" ? json.detail : `HTTP ${response.status}`;
    throw new Error(detail);
  }

  // Formato defensivo: siempre devolver un arreglo en "matches".
  if (!Array.isArray(json.matches)) {
    return { matches: [] };
  }

  return { matches: json.matches };
}

// Listener principal para mensajes del content script.
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  // Ignora mensajes de otros tipos.
  if (!message || message.type !== "CORRECTOR_MVP_CHECK") {
    return false;
  }

  // Normaliza payload de entrada.
  const payload = message.payload || {};
  const text = typeof payload.text === "string" ? payload.text : "";
  const language =
    typeof payload.language === "string" ? payload.language : DEFAULT_LANGUAGE;
  const senderUrl =
    sender && sender.url ? sender.url : sender && sender.origin ? sender.origin : "unknown";

  log("Background recibe solicitud", {
    senderUrl,
    textLength: text.length,
    language
  });

  // Si no hay texto util, devolver resultado vacio inmediatamente.
  if (!text.trim()) {
    sendResponse({ ok: true, data: { matches: [] } });
    return false;
  }

  // Ejecuta request async y responde al content script.
  checkWithBackend(text, language)
    .then((data) => {
      log("Background responde OK", {
        senderUrl,
        matchCount: Array.isArray(data.matches) ? data.matches.length : 0
      });
      sendResponse({ ok: true, data });
    })
    .catch((error) => {
      // Se estandariza error para que el content script aplique backoff.
      warn("Fallo consultando backend local:", error);
      sendResponse({
        ok: false,
        error: "BACKEND_UNAVAILABLE",
        detail: error instanceof Error ? error.message : String(error)
      });
    });

  // Mantiene el canal abierto para responder async.
  return true;
});

log("Background service worker inicializado.");
