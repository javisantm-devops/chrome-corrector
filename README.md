# CorrectorMVP

Extension de Chrome (MV3) + backend FastAPI que usa LanguageTool local.

## Requisitos

- Windows + PowerShell
- Python 3.10 o superior
- Docker Desktop encendido
- Google Chrome

## Estructura

```text
/extension
  manifest.json
  background.js
  content.js
  styles.css
/server
  main.py
  requirements.txt
init.ps1
test-page.html
README.md
```

## Puesta en marcha (recomendada)

1. Abre PowerShell.
2. Ve al proyecto:

```powershell
cd C:\Users\JSM-PC\Desktop\chrome-corrector
```

3. Ejecuta inicializacion completa:

```powershell
powershell -ExecutionPolicy Bypass -File .\init.ps1
```

4. Espera el mensaje `Inicializacion completa.` y valida:

```powershell
Invoke-RestMethod -Uri "http://127.0.0.1:8000/health"
```

Salida esperada (estructura):

```text
status       : ok
lt_server_url: http://127.0.0.1:8081/v2/check
```

5. Carga la extension en Chrome:
   1. Abre `chrome://extensions`.
   2. Activa `Developer mode`.
   3. Click en `Load unpacked`.
   4. Selecciona `C:\Users\JSM-PC\Desktop\chrome-corrector\extension`.
   5. Opcional: activa `Allow access to file URLs`.

6. Prueba en:

```text
http://127.0.0.1:5500/test-page.html
```

Escribe `Holaa mundo` en el `textarea` y espera ~900ms para ver sugerencias.

## Opciones del script

```powershell
.\init.ps1 -SetupOnly
.\init.ps1 -SkipDockerPull
.\init.ps1 -SkipTestPage
```

- `-SetupOnly`: solo prepara `.venv` y dependencias.
- `-SkipDockerPull`: no actualiza imagen Docker.
- `-SkipTestPage`: no levanta `http.server` para `test-page.html`.

## Puesta en marcha manual (sin init.ps1)

1. LanguageTool:

```powershell
docker run -d --name corrector-mvp-lt -p 8081:8010 silviof/docker-languagetool
```

2. Verifica LanguageTool:

```powershell
Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:8081/v2/check" -Body @{text="Holaa mundo"; language="es-ES"}
```

3. Backend FastAPI:

```powershell
cd C:\Users\JSM-PC\Desktop\chrome-corrector\server
py -m venv .venv
.\.venv\Scripts\python.exe -m pip install --upgrade pip
.\.venv\Scripts\python.exe -m pip install -r .\requirements.txt
$env:LT_SERVER_URL="http://127.0.0.1:8081/v2/check"
.\.venv\Scripts\python.exe -m uvicorn main:app --host 127.0.0.1 --port 8000 --reload
```

4. En otra terminal, pagina de prueba:

```powershell
cd C:\Users\JSM-PC\Desktop\chrome-corrector
py -m http.server 5500
```

5. Carga la extension en Chrome con los pasos de la seccion recomendada.

## Endpoints y flujo

- Backend health: `GET http://127.0.0.1:8000/health`
- Backend check: `POST http://127.0.0.1:8000/check`
- LanguageTool local: `POST http://127.0.0.1:8081/v2/check`

El service worker de la extension envia el texto a `http://127.0.0.1:8000/check`.

## Detener servicios

- Cierra las ventanas PowerShell abiertas por `init.ps1` (backend y test page).
- Para LanguageTool en Docker:

```powershell
docker stop corrector-mvp-lt
```

Opcional para eliminar el contenedor:

```powershell
docker rm corrector-mvp-lt
```
