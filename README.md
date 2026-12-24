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


## Optimización del buscador por estación (diciembre de 2026)

En el modo principal **Mi estación actual**, el explorador no se detiene ya en 80 tipos ni
en ocho estaciones por región. El proceso tiene dos etapas:

1. **Preselección masiva en PostgreSQL:** evalúa los artículos disponibles en la estación
   actual y compara los mejores compradores de todas las regiones con datos completos.
   Selecciona hasta 24 estaciones compradoras por artículo y ordena pares por un
   beneficio **máximo teórico**, acotado por capital, carga y volumen publicado.
2. **Validación por lotes:** recupera los niveles reales de órdenes en consultas
   agrupadas, respeta cantidades mínimas de órdenes compradoras y calcula la cantidad
   más conveniente. Solamente después consulta las rutas seguras. Se reutilizan rutas,
   nombres y estaciones durante toda la búsqueda y se limita la concurrencia externa.

Por defecto se procesan hasta **6.000 combinaciones candidatas** por búsqueda. Este
límite se configura en el servicio **api** mediante la variable opcional
`MARKET_SCAN_CANDIDATES` (admite valores entre 100 y 20.000). Aumentarlo puede
elevar considerablemente la duración, consultas de ruta y carga de la API.

La respuesta de `/api/explorer` incorpora `coverage`: artículos distintos, pares
preseleccionados, límite efectivo y si se truncó la búsqueda. La UI muestra la
cobertura y no afirma que los resultados sean exhaustivos.

**Limitaciones pendientes:** un máximo de 24 ubicaciones de destino por artículo,
la selección de candidatos basada en un precio máximo teórico, disponibilidad
variable entre sincronizaciones, precios de estructuras no necesariamente accesibles
y rutas ESI que pueden cambiar. Solo se evalúan las regiones completamente
sincronizadas. El cálculo utiliza las órdenes de compradores en su estación exacta,
sin asumir que todas las órdenes regionales sean ejecutables remotamente.

La sincronización incorpora también `min_volume` de ESI. Tras desplegar, los lotes
existentes obtendrán el dato real cuando el worker vuelva a sincronizar cada región.

Para ampliar el límite, agrega en `compose.yaml` bajo `api.environment`:
```yaml
MARKET_SCAN_CANDIDATES: "10000"
```
