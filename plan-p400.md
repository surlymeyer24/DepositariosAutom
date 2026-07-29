# Plan de implementación — Sistema de centralización lata bolsa

## Contexto del proyecto

BACARSA opera 6-15 depositarios con sistemas "lata bolsa" que generan archivos CSV con operaciones de depósito de efectivo. Cada depositario tiene una PC Windows donde el sistema genera CSVs en `C:\Archivos CSV`. Actualmente se suben a Google Drive pero el proceso es poco confiable.

Se necesita un sistema que:
1. Envíe automáticamente las filas nuevas de cada CSV desde cada depositario a un backend centralizado
2. Almacene y normalice los datos en Firestore
3. Presente los datos en una webapp React con dashboards de operaciones y monitoreo de salud de los depositarios

## Arquitectura

```
[Depositario 1..N]              [Firebase Cloud]              [Frontend]
  C# Console App (.exe)    →    Cloud Function (HTTP)    →    React webapp
  - Task Scheduler cada 1h      - Parsea, normaliza           - Dashboards
  - Lee C:\Archivos CSV          - Deduplica                   - Monitoreo
  - POST filas nuevas            - Graba en Firestore
  - state.json local
  - Auto-update remoto          Firestore
                                  ├─ depositarios/
                                  ├─ bolsas/
                                  └─ transacciones/
```

---

## Fase 1: Cloud Function — Endpoint receptor

### Objetivo
Una Cloud Function HTTP que recibe filas de CSV parseadas desde un depositario y las graba en Firestore.

### Proyecto Firebase
- Crear proyecto dedicado (ej: `latabolsa-bacarsa`)
- Runtime: Node.js + TypeScript
- Región: `southamerica-east1` (San Pablo)

### Endpoint: `POST /api/ingest`

#### Request body esperado
```json
{
  "depositarioId": "dep-001",
  "bolsaArchivo": "Bolsa_207.csv",
  "filas": [
    {
      "transaccion": 14369,
      "dni": "2000161",
      "nombre": "llovet jose eduardo",
      "sector": "Playa Turno Tarde",
      "fechaHora": "2026-06-01 19:58:06",
      "billetes": {
        "2000": 16,
        "1000": 38,
        "500": 0,
        "200": 0,
        "100": 0,
        "50": 0,
        "20": 0,
        "10": 0
      },
      "totalDeposito": 500000,
      "totalBolsa": 500000,
      "cantTotalBilletes": 89,
      "moneda": "ARS"
    }
  ]
}
```

#### Lógica de la Cloud Function

1. **Validar** el request (depositarioId presente, filas es array no vacío)
2. **Autenticar** con un API key simple en header `x-api-key` (una key por depositario o compartida, configurable por entorno). No usar Firebase Auth porque los clientes son scripts, no usuarios.
3. **Normalizar** cada fila:
   - `nombre`: convertir a Title Case ("llovet jose eduardo" → "Llovet Jose Eduardo")
   - `sector`: separar en dos campos: `sector` ("Playa" o "GNC") y `turno` ("Mañana", "Tarde", "Noche"). El formato del CSV es siempre `"{Sector} Turno {Turno}"`
   - `fechaHora`: parsear string `"2026-06-01 19:58:06"` a Firestore Timestamp
   - Trimmear espacios en todos los campos string (el CSV tiene espacios sueltos)
4. **Deduplicar**: antes de grabar, verificar que no exista ya una transacción con el mismo `depositarioId` + `transaccionOriginal` (el campo `transaccion` del CSV). Esto previene duplicados si el agente reenvía por error.
5. **Escribir en batch** (Firestore batch write, máximo 500 operaciones por batch):
   - Cada fila → documento en `transacciones/`
   - Actualizar o crear documento en `bolsas/{depositarioId}_{numeroBolsa}` con últimos acumulados
   - Actualizar `depositarios/{depositarioId}.ultimaActividad` con timestamp actual
6. **Responder**:
   - `200 OK` con `{ "ok": true, "inserted": N, "duplicates": M }` si todo bien
   - `400` si el body es inválido
   - `401` si el API key no coincide
   - `500` con error genérico si falla Firestore

#### Response exitosa
```json
{
  "ok": true,
  "inserted": 15,
  "duplicates": 2,
  "bolsaId": "dep-001_207"
}
```

### Modelo de datos Firestore

#### Colección `depositarios`
```
depositarios/{depositarioId}
{
  nombre: string,           // "Depositario Centro" — se configura manualmente
  ubicacion: string,        // "Sucursal Av. Rivadavia 1234"
  sectores: string[],       // ["Playa", "GNC"] — se infiere de los datos
  activo: boolean,
  ultimaActividad: Timestamp,
  creadoEn: Timestamp
}
```

#### Colección `bolsas`
```
bolsas/{depositarioId}_{numeroBolsa}
{
  depositarioId: string,
  numero: number,            // 207
  archivoOrigen: string,     // "Bolsa_207.csv"
  fechaInicio: Timestamp,    // primera transacción
  fechaFin: Timestamp | null,// última transacción (null = activa)
  totalAcumulado: number,    // último "Total Bolsa" recibido
  totalBilletes: number,     // último "Cant.total billetes"
  cantTransacciones: number,
  moneda: string
}
```

#### Colección `transacciones`
```
transacciones/{autoId}
{
  depositarioId: string,
  bolsaId: string,           // "dep-001_207"
  transaccionOriginal: number, // 14369 (ID del CSV)
  operadorDni: string,
  operadorNombre: string,    // Normalizado a Title Case
  sector: string,            // "Playa" o "GNC"
  turno: string,             // "Mañana", "Tarde", "Noche"
  fechaHora: Timestamp,
  billetes: {
    "2000": number,
    "1000": number,
    "500": number,
    "200": number,
    "100": number,
    "50": number,
    "20": number,
    "10": number
  },
  totalDeposito: number,
  totalBolsa: number,
  cantTotalBilletes: number,
  moneda: string,
  creadoEn: Timestamp        // timestamp de ingesta, no del CSV
}
```

#### Índices compuestos necesarios
- `transacciones`: (`depositarioId` ASC, `fechaHora` DESC) — para listar por depositario
- `transacciones`: (`bolsaId` ASC, `fechaHora` ASC) — para ver el timeline de una bolsa
- `transacciones`: (`depositarioId` ASC, `sector` ASC, `fechaHora` DESC) — para filtrar por sector
- `transacciones`: (`operadorDni` ASC, `fechaHora` DESC) — para buscar por operador

#### Seguridad Firestore Rules
```
rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {
    match /depositarios/{doc} {
      allow read: if request.auth != null;
      allow write: if false; // Solo Cloud Functions
    }
    match /bolsas/{doc} {
      allow read: if request.auth != null;
      allow write: if false;
    }
    match /transacciones/{doc} {
      allow read: if request.auth != null;
      allow write: if false;
    }
  }
}
```
Las escrituras solo ocurren desde Cloud Functions (admin SDK, bypasea rules).

---

## Fase 2: Agente C# — Console App en cada depositario

### Objetivo
Una aplicación de consola .NET que corre cada 1 hora via Task Scheduler, lee CSVs de `C:\Archivos CSV`, y envía solo las filas nuevas al endpoint de la Cloud Function.

### Stack técnico
- .NET 8 (o la versión que uses en CyberWatch para consistencia)
- Publicación: single-file self-contained (`win-x64`), no requiere .NET instalado
- Dependencias NuGet:
  - `CsvHelper` — parsing robusto de CSV con manejo de encoding y edge cases
  - `Serilog` + `Serilog.Sinks.File` — logging rotativo a archivo
  - `System.Text.Json` — serialización (built-in, no requiere paquete extra)

### Estructura del proyecto

```
LataBolsa.Agent/
├── LataBolsa.Agent.csproj
├── Program.cs                // Entry point, orquesta el flujo
├── Models/
│   ├── AppConfig.cs          // Modelo para appsettings.json
│   ├── SyncState.cs          // Modelo para state.json
│   └── CsvRow.cs             // Modelo que mapea una fila del CSV
├── Services/
│   ├── CsvReaderService.cs   // Lee y parsea CSVs con CsvHelper
│   ├── StateService.cs       // Lee/escribe state.json
│   └── ApiClient.cs          // POST al endpoint con HttpClient
├── CsvRowMap.cs              // Mapping de CsvHelper (columnas → propiedades)
├── appsettings.json          // Configuración del depositario
└── state.json                // Generado en runtime (no incluir en build)
```

### appsettings.json
```json
{
  "depositarioId": "dep-001",
  "csvPath": "C:\\Archivos CSV",
  "csvPattern": "Bolsa_*.csv",
  "endpoint": "https://southamerica-east1-latabolsa-bacarsa.cloudfunctions.net/api/ingest",
  "apiKey": "clave-secreta-compartida",
  "logPath": "logs"
}
```

### state.json (generado automáticamente en runtime)
```json
{
  "archivos": {
    "Bolsa_207.csv": {
      "lineasEnviadas": 91,
      "ultimoEnvio": "2026-07-28T10:00:00Z"
    },
    "Bolsa_208.csv": {
      "lineasEnviadas": 30,
      "ultimoEnvio": "2026-07-28T10:00:00Z"
    }
  }
}
```

### Flujo de Program.cs (pseudocódigo)

```
1. Cargar appsettings.json → AppConfig
2. Inicializar Serilog (archivo rotativo diario en /logs)
3. Cargar state.json → SyncState (o crear vacío si no existe)
4. Listar archivos en csvPath que coincidan con csvPattern
5. Para cada archivo encontrado:
   a. Leer TODAS las filas con CsvReaderService (CsvHelper)
   b. Obtener lineasEnviadas del state para este archivo
   c. Tomar solo las filas desde el índice lineasEnviadas en adelante
   d. Si no hay filas nuevas → skip, loguear "sin cambios"
   e. Si hay filas nuevas:
      - Armar el payload JSON: { depositarioId, bolsaArchivo, filas }
      - POST al endpoint via ApiClient con header x-api-key
      - Si respuesta HTTP 200 y body.ok == true:
        * Actualizar state: lineasEnviadas = total de filas actual
        * Loguear: "Bolsa_207.csv: 15 filas enviadas, 2 duplicados"
      - Si falla (timeout, error HTTP, sin conexión, respuesta != 200):
        * NO actualizar state (se reintentará en próximo ciclo)
        * Loguear error con detalle: status code, body de respuesta, excepción
6. Guardar state.json con los cambios
7. Loguear resumen: "Ciclo completado. 3 archivos procesados, 15 filas enviadas."
8. Exit code 0 (éxito) o 1 (algún error)
```

### CsvHelper Mapping

El CSV tiene este header (notar los espacios después de las comas):
```
Transaccion, DNI, Nombre, Sector, Fecha / Hora, 2000, 1000, 500, 200, 100, 50, 20, 10, Total dep., Total Bolsa, Cant.total billetes,Moneda
```

El ClassMap de CsvHelper debe:
- Trimmear espacios en los nombres de columna y en los valores
- Mapear las columnas de denominación (2000, 1000, etc.) a un diccionario o a propiedades individuales
- Parsear "Fecha / Hora" como DateTime (formato: `yyyy-MM-dd HH:mm:ss`)
- Trimmear el campo Moneda (viene como ` ARS` con espacio adelante)

Ejemplo de CsvRow:
```csharp
public class CsvRow
{
    public int Transaccion { get; set; }
    public string Dni { get; set; }
    public string Nombre { get; set; }
    public string Sector { get; set; }
    public DateTime FechaHora { get; set; }
    public int B2000 { get; set; }
    public int B1000 { get; set; }
    public int B500 { get; set; }
    public int B200 { get; set; }
    public int B100 { get; set; }
    public int B50 { get; set; }
    public int B20 { get; set; }
    public int B10 { get; set; }
    public decimal TotalDeposito { get; set; }
    public decimal TotalBolsa { get; set; }
    public int CantTotalBilletes { get; set; }
    public string Moneda { get; set; }
}
```

### Particularidades del CSV que el parser debe manejar
- Encoding: archivo con `\r\n` (Windows). Abrir con `StreamReader(path, Encoding.UTF8)` o `Encoding.Latin1` si UTF8 falla (probar con archivo real).
- Header con espacios tras comas: CsvHelper lo maneja con `TrimOptions.Trim` en la configuración.
- Nombres con casing inconsistente: enviar tal cual, la normalización la hace el backend.
- Campo Moneda con espacio adelante (` ARS`): trimmear.
- Transacciones con saltos de ID: no asumir secuencialidad, solo contar líneas.
- Filas con todos los billetes en 0 pero TotalDeposito > 0: procesar normalmente, no filtrar.

### Publicación

```bash
dotnet publish -c Release -r win-x64 --self-contained true -p:PublishSingleFile=true -p:IncludeNativeLibrariesForSelfExtract=true
```

Genera un único `.exe` (~30MB) que no requiere .NET instalado en la máquina destino.

### Deploy en cada depositario

Estructura en la máquina:
```
C:\LataBolsa-Agent\
├── LataBolsa.Agent.exe      // El exe publicado
├── appsettings.json         // Configuración específica de este depositario
├── state.json               // Generado automáticamente
└── logs/
    └── 2026-07-28.log       // Logs rotativos diarios
```

### Actualización remota

El exe soporta actualización remota reutilizando el patrón ya desarrollado internamente. Cuando se publica una nueva versión:
1. Se sube el nuevo exe a un repositorio central (Cloud Storage, Drive, o endpoint propio)
2. Un mecanismo (a definir según el patrón existente) descarga y reemplaza el exe en cada depositario
3. En el siguiente ciclo de Task Scheduler, se ejecuta la versión nueva

NOTA: El appsettings.json NO se sobreescribe en la actualización — es específico por depositario. Solo se reemplaza el .exe.

### Task Scheduler

Crear tarea programada en cada depositario:
- Nombre: `LataBolsa-Sync`
- Trigger: cada 1 hora, todos los días, empezando a las 00:00
- Acción: `C:\LataBolsa-Agent\LataBolsa.Agent.exe`
- Configuración:
  - "Run whether user is logged on or not"
  - "Run with highest privileges" (no debería ser necesario, pero por si acaso con permisos de carpeta)
  - Si falla, reintentar 3 veces con 5 minutos de intervalo
  - No iniciar nueva instancia si la anterior sigue corriendo

---

## Fase 3: Webapp React — Dashboard y monitoreo

### Objetivo
Webapp React con Firebase Auth para visualizar operaciones y monitorear salud de depositarios.

### Stack
- React + TypeScript + Vite
- Tailwind CSS
- Firebase Auth (email/password para usuarios internos de BACARSA)
- Firestore (realtime listeners)
- Recharts para gráficos

### Vistas principales

#### 1. Dashboard general (`/`)
- Tarjetas resumen: total depositarios activos, total depositado hoy, cantidad de operaciones hoy
- Tabla de depositarios con indicador de última actividad:
  - Verde: última actividad < 2 horas
  - Amarillo: entre 2 y 6 horas
  - Rojo: > 6 horas (posible problema)
- Gráfico de barras: total depositado por depositario (últimos 7 días)

#### 2. Vista por depositario (`/depositario/:id`)
- Info del depositario (nombre, ubicación, sectores)
- Bolsa activa actual con acumulado y progreso
- Historial de bolsas (tabla paginada)
- Gráfico de línea: depósitos por hora del día (para detectar patrones o anomalías)
- Lista de operadores activos con totales

#### 3. Vista por bolsa (`/bolsa/:id`)
- Timeline de todas las transacciones de la bolsa
- Acumulado corrido en gráfico de línea
- Desglose por denominación (gráfico de barras apiladas)
- Filtros por operador, turno, sector

#### 4. Monitoreo (`/monitoreo`)
- Estado de cada depositario: última actividad, última bolsa, estado de conexión
- Alertas: depositarios sin datos en más de X horas (configurable)
- Log de ingestas recientes (últimas 50 subidas con timestamp, depositario, cantidad de filas)

### Autenticación
- Firebase Auth con email/password
- Roles: ADMIN (ve todo, puede configurar depositarios), VIEWER (solo lectura)
- Guardar rol en custom claims de Firebase Auth o en colección `usuarios/` en Firestore

### Queries principales del frontend

```typescript
// Dashboard: depositarios activos
db.collection('depositarios')
  .where('activo', '==', true)
  .orderBy('ultimaActividad', 'desc')

// Transacciones de un depositario (paginadas, últimas primero)
db.collection('transacciones')
  .where('depositarioId', '==', id)
  .orderBy('fechaHora', 'desc')
  .limit(50)

// Bolsas de un depositario (últimas primero)
db.collection('bolsas')
  .where('depositarioId', '==', id)
  .orderBy('fechaInicio', 'desc')

// Transacciones de una bolsa (orden cronológico)
db.collection('transacciones')
  .where('bolsaId', '==', bolsaId)
  .orderBy('fechaHora', 'asc')

// Monitoreo: depositarios sin actividad reciente
db.collection('depositarios')
  .where('activo', '==', true)
  .where('ultimaActividad', '<', hace2Horas)
```

---

## Fase 4: Setup inicial de depositarios

### Procedimiento por depositario (una vez, vía AnyDesk)

1. Crear carpeta `C:\LataBolsa-Agent\`
2. Copiar `LataBolsa.Agent.exe`
3. Crear `appsettings.json` con el `depositarioId` asignado y verificar que `csvPath` apunte a `C:\Archivos CSV`
4. Correr manualmente para testear: doble click en el exe o desde cmd
5. Verificar en Firestore que llegaron los datos
6. Crear tarea en Task Scheduler con la configuración descrita arriba
7. Registrar el depositario en Firestore (crear documento en `depositarios/` con nombre, ubicación, sectores)

### Tabla de mapeo de depositarios (COMPLETAR ANTES DE EMPEZAR)

| depositarioId | Nombre              | Ubicación           | Sectores       |
|---------------|---------------------|---------------------|----------------|
| dep-001       | (completar)         | (completar)         | Playa          |
| dep-002       | (completar)         | (completar)         | Playa, GNC     |
| dep-003       | (completar)         | (completar)         | (completar)    |
| ...           | ...                 | ...                 | ...            |

---

## Orden de ejecución recomendado

### Sprint 1: Backend (estimado: 2-3 días)
1. Crear proyecto Firebase `latabolsa-bacarsa`
2. Configurar Firestore con las rules de seguridad
3. Implementar Cloud Function `/api/ingest` con toda la lógica
4. Testear con curl/Postman usando datos reales del CSV de ejemplo
5. Crear índices compuestos necesarios

### Sprint 2: Agente C# (estimado: 2-3 días)
1. Crear proyecto .NET console app
2. Implementar CsvReaderService con CsvHelper y el mapping del CSV
3. Implementar StateService para tracking de filas enviadas
4. Implementar ApiClient para POST al endpoint
5. Integrar todo en Program.cs
6. Publicar como single-file self-contained
7. Testear end-to-end en UN depositario vía AnyDesk
8. Verificar datos en Firestore

### Sprint 3: Frontend (estimado: 4-5 días)
1. Scaffold React + Vite + Tailwind + Firebase
2. Implementar autenticación (login page + route guards)
3. Dashboard general con tarjetas y tabla de depositarios
4. Vista por depositario con historial de bolsas
5. Vista por bolsa con timeline y gráficos
6. Vista de monitoreo con indicadores de salud

### Sprint 4: Rollout (estimado: 1-2 días)
1. Completar tabla de mapeo de depositarios
2. Desplegar agente en todos los depositarios via AnyDesk
3. Verificar que todos reportan datos
4. Configurar mecanismo de actualización remota

---

## Datos de ejemplo para testing

### CSV de referencia: estructura del header
```
Transaccion, DNI, Nombre, Sector, Fecha / Hora, 2000, 1000, 500, 200, 100, 50, 20, 10, Total dep., Total Bolsa, Cant.total billetes,Moneda
```

### Filas de ejemplo
```
14369,2000161,llovet jose eduardo,Playa Turno Tarde,2026-06-01 19:58:06,16,38,0,0,0,0,0,0,500000,500000,89, ARS
14370,2000161,llovet jose eduardo,Playa Turno Tarde,2026-06-01 22:04:16,28,89,12,0,2,0,2,0,611240,1111240,255, ARS
14371,999996,avendano francisco,Playa Turno Noche,2026-06-01 23:35:56,4,11,16,0,0,0,0,0,247000,1358240,304, ARS
```

### Particularidades conocidas del CSV
- Hay transacciones con todos los billetes en 0 pero `Total dep.` > 0 (ej: 100000). Posible depósito de monedas o ajuste manual. Almacenar igualmente, no filtrar ni rechazar.
- Los IDs de transacción tienen saltos (ej: 14383 → 14385). No asumir secuencialidad. El tracking se basa en conteo de líneas, no en IDs.
- Algunos depositarios tienen sector "GNC" además de "Playa" (ej: "GNC Turno Tarde").
- El número de bolsa NO es único globalmente, solo dentro de cada depositario. Por eso el ID compuesto es `{depositarioId}_{numeroBolsa}`.
- Los nombres vienen con casing inconsistente ("fLORENCIA cABRERA", "llovet jose eduardo"). Se normaliza a Title Case en el backend.
- El campo Moneda siempre es "ARS" (con espacio adelante en el CSV: " ARS").
