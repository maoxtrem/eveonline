# EVEMI — EVE Market Intelligence

Explorador de mercados públicos de EVE Online y buscador automático de operaciones de compra y venta con margen positivo. Los precios son datos reales de ESI almacenados en PostgreSQL; **no se inventan oportunidades** cuando no hay información.

## Arranque

Requiere Docker Compose. Para iniciar toda la infraestructura:

```bash
docker compose up -d --build --force-recreate
docker compose ps
docker compose logs -f worker
```

- Aplicación: http://localhost:3000
- API: http://localhost:3001
- PostgreSQL: volumen persistente `postgres_data`.
- Worker: servicio Docker `worker`, independiente de `api` y `web`.

**La primera descarga no es instantánea**. El worker descarga las órdenes públicas de cada región por páginas. La aplicación puede mostrar mercados aún pendientes sin confundirlos con mercados vacíos.

## Fase 1 — Worker de sincronización (implementada)

`apps/api/src/worker.ts` sincroniza inicialmente once regiones, priorizando cinco centros comerciales: The Forge/Jita, Domain/Amarr, Sinq Laison/Dodixie, Heimatar/Rens y Metropolis/Hek. Las seis secundarias son Lonetrek, The Citadel, Essence, Verge Vendor, Everyshore y Tash-Murkon.

Cada región utiliza **descarga paginada sin filtro de producto** (`GET /markets/{region_id}/orders/?order_type=all&page=N`). Los pedidos se escriben en una tabla de staging temporal por lote (`market_order_stage`). Cuando todas las páginas se han descargado y validado, el worker sustituye **órdenes, resúmenes por estación y metadatos de sincronización en una única transacción**. Si ESI falla, la última versión publicada sigue disponible y el error queda registrado.

- Regiones prioritarias: `MARKET_SYNC_INTERVAL_MS=600000` (10 minutos por defecto).
- Regiones secundarias: `MARKET_SECONDARY_INTERVAL_MS=1800000` (30 minutos por defecto).
- Evita consultas con frecuencia superior a la caché de cinco minutos de ESI.
- En 429/5xx aplica reintentos y backoff; solo hay un worker regional por despliegue.
- Si el proceso se reinicia, descarta lotes incompletos y comienza una descarga limpia.
- Las tablas se preparan con `apps/api/src/schema.ts` al arrancar API y worker.

Verifica:

```bash
curl http://localhost:3001/api/sync/regions
docker compose logs --tail=100 worker
```

Los estados por región indican `pending`, `running`, `ready` o `error`, número de páginas, fecha del último lote completo y error más reciente. **Solo ejecuta una instancia del worker contra una misma base de datos**, pues esta versión no añade bloqueo distribuido.

## Fase 2 — Catálogo y navegador de mercado (implementada)

Los datos estáticos (`types.jsonl`, `marketGroups.jsonl`) se descargan desde la SDE oficial y se importan a PostgreSQL: nombres, categorías jerárquicas y volúmenes. El worker inicia esta sincronización y vuelve a intentarla diariamente. El menú «Explorar mercado» presenta:

- Navegación por categorías y subcategorías.
- Búsqueda de productos por nombre.
- Libros de órdenes de compra y venta de una región, con cantidad, precio y estación.
- Fechas y estado de actualización de cada región.
- Paginación del catálogo.

Endpoints:

```
GET /api/catalog/status
GET /api/items/search?q=Rifter
GET /api/market/categories
GET /api/market/categories?parentId=6
GET /api/market/catalog?q=Rifter&limit=40
GET /api/market/catalog?groupId=6
GET /api/market/orders/local?typeId=587&regionId=10000002
GET /api/sync/regions
```

Los datos de mercado se consultan **desde PostgreSQL**. La API puede resolver nombres de estaciones NPC mediante el endpoint de nombres de ESI y guardarlos en caché persistente.

## Fase 3 — Motor automático de oportunidades (implementación inicial)

La pantalla «Buscar ganancias» consulta `market_order_summary` para elegir hasta 80 artículos cuyo precio y volumen permitan una operación potencialmente rentable **dentro del capital y capacidad de carga**. Para cada candidato, recupera del PostgreSQL las órdenes reales y evalúa cantidades, profundidad, impuestos, transporte configurado, rutas y seguridad high-sec. Las ventas inmediatas se comparan con las **órdenes de compra existentes** en la ubicación destino.

- Capital por defecto: **1.000.000 ISK**.
- «Solo ganancias» activado.
- Margen mínimo inicial: **5 %** (editable en opciones avanzadas).
- Costes de transporte opcionales; en cero **no están incluidos**.
- High-sec sigue siendo un filtro obligatorio de las rutas en este modo.
- La búsqueda de ganancias es **una preselección de candidatos**, no una garantía de ganancia ni de que se revisaron todas las combinaciones de estaciones del universo.
- El modo «global parcial» sigue comparando los cinco principales mercados. Las seis regiones secundarias se seleccionan como destinos específicos.

Ejemplo:

```bash
curl 'http://localhost:3001/api/explorer?mode=hub&origin=jita&capital=1000000&capacity=5000&destinations=amarr,dodixie,rens,hek&includeLosses=false&minMargin=5'
```

## Precauciones y limitaciones conocidas

1. La fecha de una orden indica cuándo la observó el worker, no garantiza que continúe disponible en el juego.
2. ESI no incluye estructuras privadas sin autorización.
3. Las órdenes regionales pueden cambiar durante una descarga; los lotes se publican atómicamente, pero ESI no ofrece una instantánea global de todos los mercados al mismo instante.
4. La búsqueda automática usa un conjunto limitado de candidatos para evitar miles de comprobaciones de ruta por consulta. No promete encontrar el óptimo matemático global.
5. El historial por tipo está disponible a través de la ruta heredada `/api/history`; todavía **no se sincroniza íntegramente en el worker**.
6. No incluye autenticación EVE SSO ni búsquedas entre estructuras privadas.
7. No usar más de una instancia del worker con la misma base de datos hasta implementar control de liderazgo.

## Validación

```bash
npm ci
npm run typecheck
npm run build
docker compose config
docker compose up -d --build --force-recreate
docker compose ps
docker compose logs --tail=100 api worker
```

También existe `.github/workflows/validate.yml` para ejecutar compilación y comprobación de tipos en GitHub Actions.

## Fuentes oficiales

- ESI: https://developers.eveonline.com/docs/services/esi/
- Caché y límites de órdenes: https://developers.eveonline.com/blog/market-orders-rate-limit-rolls-out-on-february-24-2026
- SDE: https://developers.eveonline.com/docs/services/static-data/


## Motor de oportunidades de alta cobertura (diciembre de 2026)

El modo principal **Buscar ganancias > Mi estación actual** compara las órdenes
sin descargar mercados al pulsar Buscar. El worker es el único responsable de
sincronizar periódicamente los libros regionales oficiales de ESI.

### Arquitectura

1. **ESI -> PostgreSQL:** el worker descarga las órdenes de las regiones
   configuradas. Publica `market_orders` y `market_order_summary`
   **atómicamente por región**, sin exponer descargas a medio completar.
   También conserva `min_volume` de la orden compradora.
2. **SDE -> grafo estático local:** el worker descarga diariamente, cuando hace
   falta, `mapSolarSystems.jsonl` y `mapStargates.jsonl` de la fuente oficial.
   Guarda sistemas, seguridad y conexiones en PostgreSQL. La API construye un
   árbol BFS reutilizable para cada sistema de origen; así calcula rutas por
   **puertas estelares high-sec sin invocar ESI por cada destino**. Hasta que la
   importación esté lista, recurre al servicio de rutas ESI y conserva sus
   respuestas validadas en `market_secure_routes`.
3. **Preselección PostgreSQL:** índices especializados permiten comparar todos
   los artículos de la estación de origen con los compradores sincronizados.
   Se consideran por defecto hasta **128 estaciones por artículo**, ordenadas
   por un máximo **teórico** de beneficio (precio, volumen, capital y bodega).
   Esto no equivale a un precio garantizado.
4. **Validación exacta por lotes:** la API recupera los niveles de precio y
   cantidades de las órdenes reales de las estaciones candidatas. Evalúa cada
   operación con el motor `trade-depth.ts`, sujeta a cantidades mínimas de los
   compradores, capital, capacidad e impuesto configurado. Solo entonces aplica
   la ruta segura local y el coste de transporte, si se indicó.
5. **Nombres en lotes:** estaciones y sistemas se consultan primero en
   PostgreSQL/SDE. Los nombres que falten se resuelven con llamadas ESI
   agrupadas y se conservan localmente; no se realiza una consulta por cada
   oportunidad detectada.
6. **Redis opcional:** resultados completos se reutilizan durante 120 segundos
   con claves que incluyen parámetros y las fechas de los últimos lotes
   regionales **completos**. Una nueva sincronización genera otra clave y
   no reutiliza resultados antiguos. La API sigue funcionando sin Redis.
7. **Protección temporal:** se ignoran regiones cuyos precios tengan más de
   180 minutos sin una sincronización completa. Cuando cambian los lotes
   regionales durante un análisis, se advierte y no se guarda el resultado
   en caché.

### Límites configurables

En `compose.yaml`, dentro de `api.environment`:

```yaml
MARKET_SCAN_CANDIDATES: "12000"        # máximas combinaciones preseleccionadas (100..20000)
MARKET_TARGETS_PER_ITEM: "128"         # estaciones por artículo (24..1024)
MARKET_MAX_RESULTS: "750"              # filas devueltas al navegador (100..2000)
MARKET_MAX_SNAPSHOT_AGE_MINUTES: "180" # máxima antigüedad permitida (30..1440)
REDIS_ENABLED: "true"
REDIS_HOST: redis
REDIS_PORT: "6379"
```

**Analizar 12.000 candidatos no significa devolver 12.000 filas.** Se
evalúan las combinaciones disponibles y solo se transfieren las mejores 750
para evitar una página pesada. La respuesta `/api/explorer` incluye
`coverage`, que informa cuántos artículos, pares y resultados se evaluaron,
si se alcanzó un límite y si cambió el estado del mercado durante el cálculo.

La búsqueda no promete exhaustividad matemática: la preselección usa cotas
superiores, existe un límite por artículo y solo se cubren las regiones
sincronizadas. Tampoco garantiza que una orden siga activa después de viajar,
que una estructura privada sea accesible ni la ausencia de gankeos en high-sec.

### Despliegue y comprobación

```bash
cd /home/maoxtrem/eveonline
git pull origin main
docker compose up -d --build --force-recreate api worker web redis
docker compose ps
docker compose logs --tail=80 worker api
docker compose exec redis redis-cli ping
curl http://localhost:3001/api/market/route-engine
```

Después del primer despliegue, el worker debe descargar el grafo SDE; el
endpoint `route-engine` indicará `local-sde` cuando la importación
termine. La primera búsqueda puede tardar más mientras se calientan cachés
y PostgreSQL crea sus índices. No borres el volumen PostgreSQL: las nuevas
tablas e índices se crean mediante `ensureSchema()`.

Para validar cálculos y rutas después de modificar código:

```bash
npm run typecheck
npm run test
npm run build
```

**Herramientas que no se añadieron:** PgBouncer y particionado. Una única API
local con `pg.Pool` no demuestra todavía un cuello de botella de conexiones,
y el worker ya renueva por región en transacciones. Añadir infraestructura sin
mediciones puede empeorar la latencia y complejizar el despliegue.

Documentación oficial: 
- [CCP SDE estático](https://developers.eveonline.com/docs/services/static-data/)
- [CCP cálculo de rutas local](https://developers.eveonline.com/docs/guides/route-calculation/)


## Rutas por producto (módulo de búsqueda por artículo)

El aside incluye **Rutas por producto**, junto a Explorar mercado y Buscar ganancias.
El módulo usa el mismo catálogo de categorías SDE con búsqueda por nombre y permite
escoger cualquier **sistema solar conocido** como ubicación actual (o una estación
indexada). Al elegir artículo y ubicación, busca automáticamente; el botón permite
repetir la búsqueda después de ajustar los filtros.

Recorrido comprobado:

1. Sistema donde estás → estación donde hay una **orden de venta** ejecutable.
2. Estación de compra → estación donde existe una **orden de compra** ejecutable.

Ambos tramos deben estar conectados por una ruta completamente high-sec, determinada
por el mapa local SDE o, antes de que termine su importación, por el respaldo ESI.
Las rutas verificadas que no cumplen ese criterio se descartan.

El backend `/api/product-routes/search` compara órdenes reales agrupadas en PostgreSQL,
respeta capital, capacidad de bodega, volumen unitario, profundidad y mínimos de compra;
deduce impuesto de venta y el coste configurable de ambos tramos. Devuelve inversión,
cantidad, volumen, margen, saltos para recoger, saltos para entregar y saltos totales,
con ganancia por salto. Los resultados se pueden ordenar por beneficio, saltos,
ISK/salto o seguridad mínima. La respuesta incluye número de candidatos revisados
y límites alcanzados; usa Redis opcional y queda invalidada al publicar nuevos datos
regionales.

**Límites importantes:** se consideran hasta 1.200 parejas prometedoras de estaciones
y hasta 24 compradores por vendedor; la preselección prioriza beneficio potencial,
no proximidad. No se garantiza encontrar el óptimo matemático ni todas las rutas.
Solo se incluyen órdenes en estaciones públicas y de las regiones sincronizadas en las
últimas tres horas. Las órdenes de compra con alcance regional (fuera de su estación)
y los mercados de estructuras privadas todavía no se consideran. Los saltos no
incluyen tiempo de alineación, viaje, riesgo de gankeo, combustible ni tarifas no
configuradas. High-sec reduce el riesgo, no lo elimina.

**Mejoras futuras sugeridas:** precalcular las mejores rutas con distancia desde la
ubicación; estimar ISK/hora incluyendo velocidad de nave; tener en cuenta
probabilidad y volumen histórico de venta; permitir seguimiento de órdenes,
costes de transporte e itinerarios con varias compras y entregas. Estas mejoras no
están implementadas y deben evaluarse con datos reales.

### Ampliación y optimización de búsqueda por producto

El aviso «Se alcanzó el límite de preselección» indica que todavía existen
parejas de estaciones que NO se han analizado. No significa que el producto
no tenga más compradores ni que las rutas mostradas sean las óptimas.

El módulo permite ahora tres profundidades:

| Modo | Límite de parejas | Compradores por estación vendedora |
| --- | ---: | ---: |
| Rápida | 1.200 | 24 |
| Amplia | 5.000 | 64 |
| Profunda | 12.000 | 128 |

La selección por **menos saltos** prioriza sistemas de recogida próximos al
piloto desde la propia consulta PostgreSQL. La selección **ISK/salto**
pondera las ganancias teóricas por distancia de recogida. El algoritmo
ordena las rutas verificadas (ambos tramos) según el criterio elegido
ANTES de elegir cuáles resultados devolver al navegador. Por tanto, ya
no se limita a ordenar un subconjunto de 50 resultados preseleccionados
por ganancia. Sigue siendo heurístico: no garantiza el óptimo global.

Cuando el mapa SDE local está disponible, se genera una única tabla de
distancias high-sec desde la ubicación actual y PostgreSQL descarta
orígenes/destinos inaccesibles antes de consultar órdenes completas.
Cada libro de órdenes por estación se recupera una sola vez durante cada
búsqueda, aunque aparezca en múltiples pares. Los mercados se consultan
desde PostgreSQL, no desde ESI por operación. Redis conserva una respuesta
durante 90 segundos mientras no cambien las generaciones sincronizadas.

**Degradación segura:** antes de la primera importación del mapa high-sec,
el análisis se limita a 100 parejas y utiliza rutas ESI validadas. Cuando
el worker publica el mapa SDE, la búsqueda amplia y profunda se habilita
automáticamente. Incluso la búsqueda profunda sigue limitada por número
de parejas, compradores por vendedor, regiones sincronizadas y
accesibilidad de órdenes de estación.


### Botón «Ruta terminada» y actualización puntual de órdenes

En **Rutas por producto**, cada oportunidad permite marcar **Ruta terminada**.
No se borra ninguna orden directamente desde la interfaz. En su lugar:

1. La API crea una tarea duradera en `market_product_refresh_jobs`.
2. El worker la atiende en cuanto termine la sincronización regional que tenga
   actualmente en marcha; la cola tiene prioridad frente a nuevos ciclos completos.
3. Consulta ESI con `type_id` **solo para el artículo seleccionado** en la
   región de recogida y en la región de entrega. Si son la misma región,
   se consulta una sola vez.
4. Cada región se publica en una transacción: elimina y reemplaza únicamente
   las órdenes de ese `type_id` y reconstruye sus resúmenes por estación.
   No se alteran órdenes de otros productos.
5. `market_product_sync` registra la actualización por producto/región y
   modifica las generaciones usadas por la caché de la búsqueda. El resultado
   se vuelve a calcular cuando la tarea termina.
6. La interfaz muestra **Pendiente → Sincronizando → Actualizado** y
   después desmarca automáticamente la opción. Si falla, se informa el error.

Se incluye una protección contra duplicación por producto y pareja de regiones
y un intervalo de 90 segundos entre solicitudes iguales. ESI puede almacenar
respuestas en caché durante varios minutos, de modo que una petición puntual no
garantiza cambios instantáneos. Los precios deben verificarse en el cliente
del juego antes de ejecutar una nueva operación.

Rutas HTTP: `POST /api/product-routes/refresh` para poner en cola,
`GET /api/product-routes/refresh/:id` para consultar su estado.
Estas rutas son locales y **no incluyen autenticación**, como el resto de la
API actual: no expongas el puerto 3001 a Internet sin un sistema de acceso.


## Transporte de naves (Alpha / carguero de comercio)

El aside dispone de **Transporte de naves**, un modo de `ProductRoutes` que
reutiliza el explorador por categorías, los mismos cálculos `tradeDepth`,
el mapa high-sec local, la caché Redis y los libros de órdenes PostgreSQL.
No inicia un segundo worker, no sincroniza nuevas regiones y no consulta
ESI al pulsar Buscar.

El modo de naves limita el catálogo a la rama **Ships / Naves** del árbol
de grupos del mercado y valida en el backend que el producto realmente es
una nave. El cálculo usa `volume_m3` del catálogo SDE que da preferencia
a `packagedVolume`, **no el volumen ensamblado**. Para evitar falsos
positivos, `packaged_volume_verified` registra si el SDE proporcionó un
volumen empaquetado válido; el módulo bloquea operaciones si esa
información todavía no fue importada. El worker actualizará ese atributo
al sincronizar el catálogo tras reconstruir los contenedores.

Para cada ruta se muestran estaciones donde comprar y vender, tramos
high-sec de recogida y entrega, naves que caben según tu bodega real,
capital, beneficio neto estimado, ISK por m³ y cantidad. Se puede solicitar
la actualización puntual con **Ruta terminada** usando el mismo worker
existente. Solo se calculan oportunidades de **naves empaquetadas**,
no transporte de naves ensambladas mediante bahías especiales.

El usuario debe introducir la capacidad de su propia nave y confirmar
que puede volar el carguero según las habilidades de Alpha/Omega.
No se promete compatibilidad Alpha de las naves que se compran o transportan;
vender una nave no exige poder pilotarla. Las restricciones de carga,
precio, impuestos, alcance de órdenes y datos regionales siguen las mismas
limitaciones del módulo de rutas individuales.

## EVEMI AI — análisis opcional después de Buscar ganancias

La búsqueda manual sigue intacta. Después de ejecutar **Buscar ganancias**,
el botón **Analizar con IA** envía hasta 12 oportunidades seleccionadas a
`POST /api/intelligence/analyze`. El backend consulta en PostgreSQL las órdenes
de compra existentes en otras estaciones, verifica cantidad completa,
mínimos de compra y rutas high-sec. Calcula posibles ganancias alternativas
tras impuestos, y compone un resumen pequeño para el modelo local.
No realiza nuevas llamadas al mercado ESI, ni descarga órdenes, ni juega automáticamente.

La respuesta contiene `findings` (puntuación determinista, otros compradores,
precio alternativo y ruta), `interpretation` (razonamiento) y
`provider` (`ollama` o `rules`). Si el modelo no está disponible,
la recomendación matemática permanece operativa sin ralentizar la búsqueda
normal. El análisis solo se ejecuta al pulsar el botón; no se realiza durante
los escaneos de mercado.

### GPU NVIDIA + Ollama 9B con Docker Compose

El servicio `ollama` usa `gpus: all` y red privada de Compose (sin exponer
el puerto 11434 al host). El modelo predeterminado es `qwen3.5:9b`,
configurable mediante `OLLAMA_MODEL`. Como ya está instalado en Arch Linux,
**no se descarga nuevamente**: el contenedor monta el directorio de modelos
existente del host con `OLLAMA_MODELS_PATH`.

Por defecto se usa `/home/maoxtrem/ai/ollama` (debe contener los
subdirectorios `blobs/` y `manifests/`). Verifica la ruta real de tu host
con `systemctl show ollama -p Environment`, `ls` o inspeccionando el
override del servicio; si difiere, agrégala al archivo `.env`:

```dotenv
OLLAMA_MODELS_PATH=/ruta/real/de/tus/modelos
OLLAMA_MODEL=qwen3.5:9b
```

En Arch Linux necesitas **NVIDIA Container Toolkit** configurado para Docker;
comprueba que Docker dispone de acceso a la GPU. Desde la raíz del repositorio:

```bash
docker compose up -d --force-recreate ollama
docker compose exec ollama ollama list
docker compose up -d --build --force-recreate api web
curl -s http://localhost:3001/api/intelligence/status
```

El modelo debería figurar en `ollama list` sin ejecutar `ollama pull`.
Si la lista está vacía, **no descargues el modelo todavía**: comprueba primero
que `OLLAMA_MODELS_PATH` apunta al directorio correcto (no al padre ni a
un directorio recién creado). Para confirmar la GPU, utiliza
`docker run --rm --gpus all nvidia/cuda:12.4.1-base-ubuntu22.04 nvidia-smi`
o consulta `docker compose logs ollama`.
La RTX 3060 de 12 GB es apropiada para un modelo 9B cuantizado de ~4,7 GB
con contexto moderado; el consumo final depende del contexto y de otros
procesos que utilicen VRAM. La IA se ejecuta únicamente al pulsar
**Analizar con IA**. No requiere clave API externa.

Estado: `GET /api/intelligence/status` (modelo instalado/conectividad).
El botón y la API funcionan aunque Ollama esté detenido, utilizando reglas
deterministas; confirma siempre las órdenes y rutas antes de operar.
El plan B supone venta inmediata de TODA la cantidad en otra estación
y no suma el transporte nuevo a los ISK proyectados.
