[CmdletBinding()]
param(
    # Solo prepara entorno y dependencias, sin arrancar servicios.
    [switch]$SetupOnly,
    # Evita hacer "docker pull" para acelerar ejecuciones recurrentes.
    [switch]$SkipDockerPull,
    # No arranca servidor para test-page.html.
    [switch]$SkipTestPage,
    # Comando preferido para invocar Python (ej: py, python).
    [string]$PythonCommand = "py",
    # Imagen Docker de LanguageTool.
    [string]$LtImage = "silviof/docker-languagetool",
    # Nombre fijo del contenedor para reutilizarlo entre corridas.
    [string]$LtContainerName = "corrector-mvp-lt",
    # Puerto local para LanguageTool.
    [int]$LtPort = 8081,
    # Puerto local para FastAPI.
    [int]$BackendPort = 8000,
    # Puerto local del servidor de prueba HTML.
    [int]$TestPagePort = 5500
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

# Rutas y URLs derivadas de la ubicacion del script.
$RepoRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$ServerDir = Join-Path $RepoRoot "server"
$ExtensionDir = Join-Path $RepoRoot "extension"
$RequirementsFile = Join-Path $ServerDir "requirements.txt"
$VenvDir = Join-Path $ServerDir ".venv"
$VenvPython = Join-Path $VenvDir "Scripts\python.exe"
$LtServerUrl = "http://127.0.0.1:$LtPort/v2/check"
$BackendHealthUrl = "http://127.0.0.1:$BackendPort/health"
$TestPageUrl = "http://127.0.0.1:$TestPagePort/test-page.html"

# Salida uniforme para pasos de inicializacion.
function Write-Step {
    param([string]$Message)
    Write-Host "[init] $Message"
}

# Detecta un comando Python disponible en el sistema.
function Resolve-PythonCommand {
    param([string]$Preferred)

    $candidates = @($Preferred, "python", "python3")
    foreach ($candidate in $candidates) {
        if ([string]::IsNullOrWhiteSpace($candidate)) {
            continue
        }
        if ($null -ne (Get-Command $candidate -ErrorAction SilentlyContinue)) {
            return $candidate
        }
    }

    throw "No se encontro Python. Instala Python 3.10+ y vuelve a ejecutar."
}

# Ejecuta un comando y falla explicitamente si el exit code no es 0.
function Invoke-Checked {
    param(
        [string]$FilePath,
        [string[]]$Arguments
    )

    & $FilePath @Arguments
    if ($LASTEXITCODE -ne 0) {
        throw "Fallo el comando: $FilePath $($Arguments -join ' ')"
    }
}

# Espera hasta que un endpoint HTTP GET responda correctamente.
function Wait-HttpGet {
    param(
        [string]$Url,
        [int]$TimeoutSec = 45
    )

    $deadline = (Get-Date).AddSeconds($TimeoutSec)
    while ((Get-Date) -lt $deadline) {
        try {
            Invoke-RestMethod -Uri $Url -Method Get -TimeoutSec 5 | Out-Null
            return $true
        } catch {
            Start-Sleep -Seconds 1
        }
    }
    return $false
}

# Espera hasta que LanguageTool acepte una solicitud de ejemplo.
function Wait-LanguageTool {
    param(
        [string]$Url,
        [int]$TimeoutSec = 90
    )

    $deadline = (Get-Date).AddSeconds($TimeoutSec)
    while ((Get-Date) -lt $deadline) {
        try {
            Invoke-RestMethod -Method Post -Uri $Url -Body @{ text = "Holaa mundo"; language = "es-ES" } -TimeoutSec 5 | Out-Null
            return $true
        } catch {
            Start-Sleep -Seconds 1
        }
    }
    return $false
}

# Escapa comillas simples para componer comandos robustos en PowerShell.
function Escape-SingleQuotedString {
    param([string]$Value)
    return $Value -replace "'", "''"
}

# Abre una nueva ventana de PowerShell dejando el proceso en ejecucion.
function Start-DetachedShell {
    param([string]$Command)

    $shellPath = (Get-Process -Id $PID).Path
    Start-Process -FilePath $shellPath -ArgumentList @("-NoExit", "-Command", $Command) | Out-Null
}

# Validaciones minimas de estructura del repositorio.
if (-not (Test-Path $ServerDir)) {
    throw "No existe la carpeta server en $RepoRoot"
}
if (-not (Test-Path $ExtensionDir)) {
    throw "No existe la carpeta extension en $RepoRoot"
}
if (-not (Test-Path $RequirementsFile)) {
    throw "No existe server\requirements.txt"
}

Set-Location $RepoRoot

# Detecta Python y prepara entorno virtual del backend.
$PythonCommand = Resolve-PythonCommand -Preferred $PythonCommand
Write-Step "Python detectado: $PythonCommand"

if (-not (Test-Path $VenvPython)) {
    Write-Step "Creando entorno virtual en server\.venv"
    Invoke-Checked -FilePath $PythonCommand -Arguments @("-m", "venv", $VenvDir)
} else {
    Write-Step "Entorno virtual ya existe en server\.venv"
}

Write-Step "Actualizando pip"
Invoke-Checked -FilePath $VenvPython -Arguments @("-m", "pip", "install", "--upgrade", "pip")

Write-Step "Instalando dependencias del backend"
Invoke-Checked -FilePath $VenvPython -Arguments @("-m", "pip", "install", "-r", $RequirementsFile)

# Modo setup puro: termina aqui sin levantar servicios.
if ($SetupOnly) {
    Write-Host ""
    Write-Step "Setup completado. Ejecuta .\init.ps1 para levantar todos los servicios."
    exit 0
}

# Inicializa LanguageTool en Docker (si Docker esta disponible).
$dockerCmd = Get-Command docker -ErrorAction SilentlyContinue
if ($null -eq $dockerCmd) {
    Write-Warning "Docker no esta disponible. Levanta LanguageTool manualmente en $LtServerUrl"
} else {
    try {
        if (-not $SkipDockerPull) {
            Write-Step "Descargando/actualizando imagen $LtImage"
            Invoke-Checked -FilePath "docker" -Arguments @("pull", $LtImage)
        }

        $containerId = (& docker ps -aq -f "name=^/$LtContainerName$").Trim()
        if ($LASTEXITCODE -ne 0) {
            throw "No se pudo consultar contenedores Docker."
        }

        if ([string]::IsNullOrWhiteSpace($containerId)) {
            Write-Step "Creando contenedor de LanguageTool ($LtContainerName)"
            Invoke-Checked -FilePath "docker" -Arguments @("run", "-d", "--name", $LtContainerName, "-p", "${LtPort}:8010", $LtImage)
        } else {
            $running = (& docker inspect -f "{{.State.Running}}" $LtContainerName).Trim()
            if ($LASTEXITCODE -ne 0) {
                throw "No se pudo inspeccionar el contenedor $LtContainerName."
            }

            if ($running -ne "true") {
                Write-Step "Iniciando contenedor existente de LanguageTool ($LtContainerName)"
                Invoke-Checked -FilePath "docker" -Arguments @("start", $LtContainerName)
            } else {
                Write-Step "Contenedor LanguageTool ya estaba activo"
            }
        }

        if (Wait-LanguageTool -Url $LtServerUrl -TimeoutSec 90) {
            Write-Step "LanguageTool responde en $LtServerUrl"
        } else {
            Write-Warning "LanguageTool no respondio a tiempo en $LtServerUrl"
        }
    } catch {
        Write-Warning "No se pudo inicializar Docker/LanguageTool: $($_.Exception.Message)"
    }
}

# Arranca backend FastAPI solo si no responde ya en /health.
if (Wait-HttpGet -Url $BackendHealthUrl -TimeoutSec 2) {
    Write-Step "Backend ya estaba activo en $BackendHealthUrl"
} else {
    $escapedServerDir = Escape-SingleQuotedString -Value $ServerDir
    $escapedVenvPython = Escape-SingleQuotedString -Value $VenvPython
    $escapedLtUrl = Escape-SingleQuotedString -Value $LtServerUrl

    $backendCommand = "Set-Location '$escapedServerDir'; `$env:LT_SERVER_URL='$escapedLtUrl'; & '$escapedVenvPython' -m uvicorn main:app --host 127.0.0.1 --port $BackendPort --reload"
    Write-Step "Iniciando backend FastAPI en nueva ventana"
    Start-DetachedShell -Command $backendCommand

    if (Wait-HttpGet -Url $BackendHealthUrl -TimeoutSec 45) {
        Write-Step "Backend activo en $BackendHealthUrl"
    } else {
        Write-Warning "Backend no respondio a tiempo en $BackendHealthUrl"
    }
}

# Arranca servidor de pagina de prueba salvo que se solicite omitirlo.
if (-not $SkipTestPage) {
    if (Wait-HttpGet -Url $TestPageUrl -TimeoutSec 2) {
        Write-Step "Servidor de prueba ya estaba activo en $TestPageUrl"
    } else {
        $escapedRepoRoot = Escape-SingleQuotedString -Value $RepoRoot
        $escapedVenvPython = Escape-SingleQuotedString -Value $VenvPython
        $testPageCommand = "Set-Location '$escapedRepoRoot'; & '$escapedVenvPython' -m http.server $TestPagePort"

        Write-Step "Iniciando servidor de test-page en nueva ventana"
        Start-DetachedShell -Command $testPageCommand

        if (Wait-HttpGet -Url $TestPageUrl -TimeoutSec 20) {
            Write-Step "Pagina de prueba activa en $TestPageUrl"
        } else {
            Write-Warning "No se pudo confirmar el servidor de prueba en $TestPageUrl"
        }
    }
}

# Resumen final con endpoints relevantes.
Write-Host ""
Write-Host "Inicializacion completa."
Write-Host "- LanguageTool: $LtServerUrl"
Write-Host "- Backend health: $BackendHealthUrl"
if (-not $SkipTestPage) {
    Write-Host "- Test page: $TestPageUrl"
}
Write-Host "- Carga extension unpacked desde: $ExtensionDir"
