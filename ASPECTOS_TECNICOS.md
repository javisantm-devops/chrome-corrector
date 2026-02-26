# Aspectos Tecnicos - CorrectorMVP

## Objetivo

CorrectorMVP revisa ortografia y gramatica en campos editables del navegador y muestra sugerencias sin enviar informacion a servicios externos en la nube. Todo corre en local.

## Arquitectura

El proyecto tiene tres capas:

1. Extension de Chrome (`extension/`)
2. Backend local FastAPI (`server/`)
3. Motor de correccion LanguageTool local (Docker)

Flujo de datos:

1. El usuario escribe en un `textarea`, `input` compatible o `contenteditable`.
2. `content.js` detecta cambios y aplica debounce (`900ms`).
3. `content.js` envia mensaje al service worker (`background.js`).
4. `background.js` llama al backend en `http://127.0.0.1:8000/check`.
5. FastAPI reenvia el texto a LanguageTool en `http://127.0.0.1:8081/v2/check`.
6. El resultado vuelve a la extension para renderizar panel o subrayados.

## Componentes

### Extension (`extension/`)

- `manifest.json`:
  - Manifest V3
  - `background.service_worker = background.js`
  - `host_permissions` para `http://127.0.0.1:8000/*`
  - inyeccion de `content.js` y `styles.css` en `<all_urls>`
- `background.js`:
  - puente entre el content script y el backend local
  - normaliza errores HTTP y responde con `ok/error/detail`
- `content.js`:
  - detecta campo activo compatible
  - maneja debounce y backoff
  - renderiza panel flotante para `input/textarea`
  - subraya errores en `contenteditable` al perder foco
- `styles.css`:
  - estilos del panel de errores y subrayado ondulado rojo

### Backend (`server/`)

- `main.py`:
  - expone:
    - `GET /health`
    - `POST /check`
  - limita texto a `5000` caracteres
  - usa `httpx` async para consultar LanguageTool
  - devuelve solo `matches` al cliente
- `requirements.txt`:
  - `fastapi`
  - `httpx`
  - `uvicorn[standard]`

### Script de inicializacion (`init.ps1`)

- prepara entorno virtual en `server/.venv`
- instala dependencias Python
- levanta o reutiliza contenedor Docker `corrector-mvp-lt`
- arranca FastAPI en nueva ventana PowerShell
- arranca servidor de prueba para `test-page.html`
- valida disponibilidad de servicios por HTTP

## Configuracion y puertos

- Backend FastAPI: `127.0.0.1:8000`
- LanguageTool: `127.0.0.1:8081`
- Pagina de prueba: `127.0.0.1:5500`

Variables de entorno relevantes:

- `LT_SERVER_URL` (default: `http://127.0.0.1:8081/v2/check`)
- `LT_TIMEOUT_SECONDS` (default: `10`)

## Contratos de API

### `GET /health`

Respuesta:

```json
{
  "status": "ok",
  "lt_server_url": "http://127.0.0.1:8081/v2/check"
}
```

### `POST /check`

Request:

```json
{
  "text": "Texto a revisar",
  "language": "es-ES"
}
```

Response:

```json
{
  "matches": []
}
```

Codigos de error esperados:

- `503`: LanguageTool no disponible
- `502`: error HTTP de LanguageTool o JSON invalido

## Manejo de errores y resiliencia

- Debounce en cliente: evita spam de requests por pulsacion.
- Backoff en cliente (`5s`) cuando backend no responde.
- Descarte de respuestas obsoletas por `requestCounter`.
- Timeout configurable en backend para llamada a LanguageTool.

## Seguridad y privacidad

- No hay persistencia de texto en disco por parte de la extension o backend.
- Trafico local por `127.0.0.1`.
- CORS abierto (`*`) en backend para simplificar MVP local.

## Limitaciones actuales

- Se revisa un maximo de `5000` caracteres por solicitud.
- En `contenteditable` el subrayado se aplica en `blur` (no en tiempo real).
- `manifest.json` usa `"<all_urls>"` para inyeccion global en este MVP.

## Operacion recomendada

Desde la raiz del proyecto:

```powershell
powershell -ExecutionPolicy Bypass -File .\init.ps1
```

Luego cargar extension unpacked desde `extension/` en `chrome://extensions`.
