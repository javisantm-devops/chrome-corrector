"""Backend local del CorrectorMVP.

Expone una API minima que actua como proxy hacia LanguageTool local.
"""

import logging
import os
from typing import Any

import httpx
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

# Prefijo comun para logs del backend.
LOG_PREFIX = "[CorrectorMVP]"
# Endpoint de LanguageTool configurable por variable de entorno.
LT_SERVER_URL = os.getenv("LT_SERVER_URL", "http://127.0.0.1:8081/v2/check")
# Timeout maximo para la llamada HTTP al servidor de LanguageTool.
LT_TIMEOUT_SECONDS = float(os.getenv("LT_TIMEOUT_SECONDS", "10"))
# Limite defensivo de caracteres para evitar cargas excesivas por request.
MAX_TEXT_LENGTH = 5000
SUPPORTED_LANGUAGES = {"es-ES", "ca", "en-US"}
DEFAULT_LANGUAGE = "es-ES"

# Configuracion de logging simple para consola.
logging.basicConfig(level=logging.INFO, format="%(message)s")
logger = logging.getLogger("corrector_mvp")

# Aplicacion FastAPI principal.
app = FastAPI(title="CorrectorMVP Backend", version="0.1.0")

# CORS abierto por simplicidad en entorno local MVP.
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)


class CheckRequest(BaseModel):
    """Payload de entrada para la revision."""

    text: str = Field(...)
    language: str = Field(default=DEFAULT_LANGUAGE, min_length=2, max_length=16)


def normalize_language(value: Any) -> str:
    """Acepta solo idiomas soportados y cae a es-ES en caso contrario."""

    if not isinstance(value, str):
        return DEFAULT_LANGUAGE

    normalized = value.strip()
    if normalized not in SUPPORTED_LANGUAGES:
        return DEFAULT_LANGUAGE

    return normalized


class CheckResponse(BaseModel):
    """Respuesta reducida que solo expone la lista de coincidencias."""

    matches: list[dict[str, Any]]


@app.get("/health")
def health() -> dict[str, str]:
    """Healthcheck simple para confirmar que el backend esta vivo."""

    return {"status": "ok", "lt_server_url": LT_SERVER_URL}


@app.post("/check", response_model=CheckResponse)
async def check_text(payload: CheckRequest) -> dict[str, list[dict[str, Any]]]:
    """Revisa texto usando LanguageTool y devuelve la lista de errores detectados."""

    # Se recorta el texto para respetar el maximo soportado por este MVP.
    text = payload.text[:MAX_TEXT_LENGTH]
    language = normalize_language(payload.language)

    # Si el texto esta vacio, no se consulta LanguageTool.
    if not text.strip():
        return {"matches": []}

    logger.info(
        "%s /check text_len=%s language=%s", LOG_PREFIX, len(text), language
    )

    try:
        # Request async hacia LanguageTool enviando formato esperado por su API.
        async with httpx.AsyncClient(timeout=LT_TIMEOUT_SECONDS) as client:
            lt_response = await client.post(
                LT_SERVER_URL,
                data={"text": text, "language": language},
                headers={"Accept": "application/json"},
            )
        lt_response.raise_for_status()
    except httpx.RequestError as exc:
        # Error de red/conexion: LanguageTool no alcanzable.
        logger.warning("%s LanguageTool no disponible: %s", LOG_PREFIX, exc)
        raise HTTPException(
            status_code=503,
            detail="LanguageTool no disponible. Levanta el servidor LT local.",
        ) from exc
    except httpx.HTTPStatusError as exc:
        # LanguageTool respondio con error HTTP.
        logger.warning("%s LanguageTool error HTTP: %s", LOG_PREFIX, exc)
        raise HTTPException(
            status_code=502,
            detail=f"LanguageTool devolvio HTTP {exc.response.status_code}.",
        ) from exc

    try:
        # Se valida que la respuesta sea JSON valido.
        lt_data = lt_response.json()
    except ValueError as exc:
        logger.warning("%s Respuesta invalida de LanguageTool", LOG_PREFIX)
        raise HTTPException(
            status_code=502,
            detail="LanguageTool devolvio JSON invalido.",
        ) from exc

    # Respuesta defensiva: si "matches" no viene como lista, devolver lista vacia.
    matches = lt_data.get("matches")
    if not isinstance(matches, list):
        matches = []

    return {"matches": matches}
