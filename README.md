# EVE Market Intelligence v0.1

MVP local de análisis de mercado para EVE Online. Consulta ESI en tiempo de ejecución, cachea órdenes e histórico en PostgreSQL y no fabrica datos cuando ESI no responde.

## Arranque rápido

Requiere Docker y Docker Compose. Desde este directorio:

```bash
cp .env.example .env
docker compose up
```

Abre `http://localhost:3000`. La API queda en `http://localhost:3001` y el health check en `/health`. La primera búsqueda puede tardar porque resuelve el tipo en ESI; los resultados se guardan en `item_types`.

## Arquitectura

- `apps/web`: React 19 + Vite, dashboard responsive, Recharts y Lucide.
- `apps/api`: Fastify, cliente ESI con paginación y caché en memoria, persistencia PostgreSQL.
- `packages/shared`: tipos compartidos.
- `database`: PostgreSQL 17 con volumen persistente. Las tablas se crean automáticamente al arrancar la API.

## API

- `GET /health`
- `GET /api/regions`
- `GET /api/items/search?q=trit`
- `GET /api/market?typeId=34&regionId=10000002`
- `GET /api/history?typeId=34&regionId=10000002`
- `GET /api/sync-status?typeId=34&regionId=10000002`
- `GET /api/opportunities?destinations=amarr,dodixie,rens,hek&strategy=immediate`
- `GET /api/load-planner?capital=100000000&capacity=5000`
- `GET /api/explorer?mode=jita&strategy=immediate&destinations=dodixie`

Regiones iniciales: The Forge (`10000002`) y Domain (`10000043`). Las órdenes se obtienen bajo demanda, se procesan con paginación `x-pages` y se mantienen en cache durante cinco minutos para no golpear ESI en cada render.

La pestaña **Opportunities** parte de Jita IV - Moon 4 (`60003760`) y consume la profundidad real de las órdenes: asks de venta en la estación de origen y bids/asks en una ubicación concreta del mercado destino. Calcula capital, cantidad, impuestos, broker fee, transporte estimado, saltos ESI, beneficio bruto/neto y margen. Si los datos actuales no contienen una operación rentable, muestra un estado vacío en lugar de inventar una oportunidad.

La pestaña **Load Planner** resuelve la primera fase del optimizador: un solo destino, una nave y una carga compuesta. Evalúa segmentos de órdenes, filtra rutas high-sec validando la seguridad de cada sistema con ESI, respeta capital/capacidad y aplica un coste fijo por viaje. Usa una heurística de mochila entera por segmentos de profundidad, documentada en la respuesta de la API; la fase multiestación no se mezcla con este cálculo.

La pantalla principal **Dónde comprar y vender** muestra oportunidades individuales sin configurar previamente el planificador. `mode=jita` restringe la compra a Jita IV-4; `mode=global` compara las ubicaciones representativas sincronizadas. La respuesta incluye `diagnostics` con artículos, pares analizados y motivos de exclusión, para distinguir una tabla vacía por falta de margen, profundidad, seguridad o filtros.

## Verificación

```bash
docker compose up --build
curl http://localhost:3001/health
curl 'http://localhost:3001/api/items/search?q=trit'
```

## Pendiente para una siguiente versión

Resolver nombres públicos de estaciones/sistemas con caché de `universe`, registrar formalmente `sync_status` por endpoint, añadir migraciones numeradas, autenticación opcional, más regiones, pruebas automatizadas y un worker programado. El MVP deja visibles estados vacíos/error cuando ESI o PostgreSQL no están disponibles.
