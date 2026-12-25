---
name: house-light-graphics
description: >-
  Архитектура графики и управления house-light: meshopt GLB, каталог мебели,
  машины (группа Y), орбита/зум, расстановка, свет внутри. День — споты в
  верхней части окон; ночь — один потолочный Spot в центре каждой комнаты
  (зал — два, коридор — плюс у кабинета); у всех вариантов ночью светят
  терраса, крыльцо и навес парковки (outdoor Spot + outdoorLit); ночные
  тени мебели/машин — shadow-споты на потолках и навесах (fill без shadow
  гасить под спотом); лампы чужих вариантов не светят; не заменять светом
  с камеры и не гасить.
  Use when adding furniture or car models,
  optimizing GLB, MeshoptDecoder, furniture-tour-place, catalog.json,
  model-meta.json, nativeM/cm bounds, FOOT_CLEAR/WALL_CLEAR 1cm, crooked
  dimensions, loadModel, warmModelFiles, orbit after select, shadows, тени,
  экскурсия, tour-nav-mask, SDF, скольжение, slide, FPS, frustumCulled,
  свет, ночь, день, окна, потолок, отделка, стены, пол, плитка, подложка,
  or the house-light graphics pipeline.
  Always re-verify visible bounds (bake + catalog cm) when touching furniture
  models.
---

# house-light: графика и управление

Источник правды для ассетов и ввода. Дом (стены/крыша) строится кодом в `variant-*.js`, не из GLB. GLB — мебель, машины, мелочь топочной.

## Свет внутри — не заменять и не гасить

Два набора уже в сцене. Меняется только `intensity` в `syncInteriorLights` / `setElevation`. Не добавлять свет на камеру и не приглушать эти лампы ради теней.

### Расстановка потолочных (обязательно)

Источник правды по комнатам — `addRoomCeilingLights` в **каждом** `variant-*.js` / сборке варианта в `app.js` (не только 3.1d). При добавлении или правке любого варианта дома — те же правила света.

| Правило | Как |
| --- | --- |
| **1 лампа на помещение** | Геометрический **центр** прямоугольника комнаты (`mid(box)`). Не сдвигать `insetM` / `softExterior` от центра «чтобы не мыть окно». |
| **Зал (гостиная)** | **Две** лампы: западная и восточная половины зоны зала. |
| **Коридор** | Лампа в центре каждого участка коридора; если есть длинный рукав к кабинету — **плюс** точка у кабинета. |
| Тип | Потолочный `SpotLight` вниз (`addOneRoomCeilingLamp`), не свет с камеры. |
| `alwaysCeiling` | Гардеробы, кладовая, с/у без окна, топочная и т.п. — потолок и днём (`ALWAYS_CEILING_DAY_K` ≈ 0.26, не полная яркость — иначе пересвет). |
| Яркость ночи | Fill умеренный (`NIGHT_FILL_K` ≈ 0.55–0.6): под shadow-спотом доля fill (`NIGHT_SHADOW_FILL_K` ≈ 0.2), иначе тень угольная. Reach чуть длиннее пола. |

Плафон в центре помещения виден и днём, и ночью, с любого ракурса и расстояния. Днём рассеиватель тёмный, ночью загорается. Не прятать корпус из‑за «камера снаружи», дистанции или высоты взгляда. Снятая крыша — корпус не рисовать (`syncFixtureGlow`), Spot остаётся.

### Тени мебели / машин (обязательно, дом + улица)

Потолочные fill-Spot **без** `castShadow`. Свет без shadow map проходит сквозь стол и машину → под ними «как днём». Исправлять нельзя включением `castShadow` на всех лампах (лимит карт; `castShadow` только при создании пула `night-shadow`).

| Когда | Кто даёт тень |
| --- | --- |
| **День** | Только солнце. Оконные Spot светят и **не** кидают тень. Где солнца нет — карту не рисовать. |
| **Ночь** | Отдельный пул (`NIGHT_SHADOW_POOL`, `castShadow` с создания, днём спрятан): гостиная, кухня, мастер-спальня, остальные спальни, кабинет, терраса (и карман), навес. Не крыльцо, не коридор, не санузел. К камере не переносят. |

Правила night-shadow (не ломать):

1. По одной карте на лампу из списка `isNightShadowHome`. Лишние слоты пула прятать, не ставить в гардероб, санузел, кладовую, коридор, крыльцо.
2. Днём пул `parkNightShadowSpots` (visible false). Оконные Spot в проёмах остаются без `castShadow`. Конус ночного shadow-спота кроет дальний угол комнаты (`roomSpan`): высокая penumbra гасит тень у стен при смене ракурса.
3. Под каждым shadow-спотом — **слабый fill** (`NIGHT_SHADOW_FILL_K` ≈ 0.2), не ноль: иначе тень угольно-чёрная. Полный fill без shadow снова «пробивает» стол. Плафон lit по `targetIntensity`. Потолок яркости ночи держать умеренным (`NIGHT_SPOT_MAX` 18, `NIGHT_POINT_MAX` 16, `NIGHT_OUTDOOR_MAX` 14): выше комнаты выгорают.
4. Уличный shadow-спот → слой `OUTDOOR_LIT_LAYER`; комнатный → `ROOM_LIT_LAYER`.
5. Ночной пул не гасить watchdog’ом окон: у него нет `windowHome`. Днём его прячет только `parkNightShadowSpots`.
6. Настил + мебель bucket + **машины** (`addParkedModel` / Y*) — `outdoorLit` + слой 2, иначе уличный Spot их не освещает и тень не читается. LOD не снимает `castShadow` и `visible` ни с мебели, ни с Y01/Y02: иначе при вращении камеры тень стульев прыгает вместе с дистанцией.
7. Снятая крыша: кровля и потолок не рисуются, но остаются в солнечной тени (`setRoofShadowOnly`: `colorWrite` и `depthWrite` выключены). `applyFacadeStyle` не включает им `depthWrite` обратно — иначе невидимая кровля перекрывает подложку сверху после включения и выключения крыши. Стекло проёмов и полотна дверей в эту тень не попадают (`castShadow` остаётся выключенным) — иначе панорама гостиной сплошная тень без рисунка рам. Рисунок рам (нижние бруски и косой ригель второго света) есть и со снятой крышей, и с надетой, и в экскурсии: солнце одно, стекло не щит. Срез стен не режет тень (`clipShadows` выкл). Ночные потолочные днём не включать: со снятой крышей горит только `alwaysCeiling` (глухие комнаты, приглушённо). Корпус светильника при снятой крыше не рисовать (`syncFixtureGlow`), свет Spot остаётся.
8. `castShadow` после создания не переключать. Смена `NUM_*_LIGHTS` / `NUM_*_SHADOWS` пересобирает шейдеры и блокирует UI.

Проверка после правок света: ночь → под столом в зале/на террасе густая тень; под машиной на навесе тень; не только «в гостиной».

### Терраса / крыльцо / навес — все варианты

Ночью это тоже освещаемые «помещения». Правило **для каждого** варианта (A, A2, B, C, D*, 3.1*), у которого есть соответствующий настил или навес. Не оставлять тёмными.

| Зона | Обязательно |
| --- | --- |
| **Терраса** | Spot(ы) `outdoor: true` под софитом/карнизом над настилом. Если терраса L / с карманом у гостиной — **отдельная лампа на каждый участок**. Карман — над столом, на **низе плиты** (скат выше плиты, плафон в кровле не виден), `span` кроет стулья; ночной shadow-спот на той же точке. |
| **Крыльцо** | Spot под козырьком, центр **под козырьком** (не середина всего настила, если настил длиннее козырька). |
| **Навес парковки** | **Один** Spot по центру навеса (зона машин), не пара S/N или W/N. Не ставить лампу прямо за окном кухни/жилых комнат. |

Техника (общая, `app.js` + вариант):

1. Настил пометить `outdoorLit` + слой `OUTDOOR_LIT_LAYER` (как `markOutdoorDeck` в 3.1d), иначе пол не принимает уличный Spot.
2. Лампы: `outdoor: true`, `lightY` = низ софита (плафон вплотную, зазор под корпус). Не опускать до floor+3,1 — светильник висит в воздухе. `floorY` = верх настила; `variantId` своего варианта.
3. Мебель: `tour-furniture-bucket` в `applyRoomLitReceivers` тоже на `OUTDOOR_LIT_LAYER` — иначе стол на террасе тёмный при светлом полу.
4. Машины: `outdoorLit` + слой 2 + cast/receive shadow (см. `addParkedModel`).
5. Reach outdoor ночью = падение до настила + ~0,9 м (конёк крыльца выше 5 м — не резать 4,5 м). Shadow-спот ночью висит там же, на софите. Во втором свете плафон на зашивке ската, не на высоте обычной плиты.
6. Имена вроде «Терраса»/«Крыльцо»/«Навес-…» с `outdoor: true` не режутся `ROOM_LIGHT_SKIP` (skip только без `outdoor`).

Эталон реализации: блок уличных ламп в `variant-31d.js` (терраса + карман + крыльцо + навес W/N). При правке другого варианта — скопировать схему под его геометрию, не оставлять «как было без света».

### День / ночь

- **День** (солнце выше ~4°): светят оконные `SpotLight` в **верхней части окон и входов**. `createTourDaylight` в `tour-d2.js`: `spotY` у перемычки, луч круто вниз в комнату. Обычные потолочные почти выключены; днём горят только `alwaysCeiling`. Помещения с окном — дневной свет из проёма, не потолок.
- **Ночь** (к −4° полная яркость): потолочные Spot + shadow-споты на потолках/навесах. Оконные Spot **не в проёме** (`killAllWindowDaylightSpots(true)` — без гашения castShadow-карт). Не оставлять оконный спот в проёме — иначе «встречный свет у окна».
- Смена дня и ночи меняет число видимых Spot (`NUM_SPOT_LIGHTS` / `NUM_SPOT_LIGHT_SHADOWS`). Выключенные лампы прячем (`visible=false`, слой 31), не оставляем в шейдере с `intensity` 0: общий набор (окна + потолок + 12 night-shadow) долго линкуется и на загрузке заново печёт теневые карты. `prewarmDayNightShaders` ждёт `compileAsync` до конца. Кадр под полосой — без `shadowMap.needsUpdate`, теневые карты не перепекать. Не обрывать ожидание через 2 с: программа ещё не готова, дом пропадает. Потолок (кроме `alwaysCeiling`) включается только вместе с ночным набором (`NIGHT_SET_K`), одним вызовом, не порциями: промежуточный `NUM_SPOT_LIGHTS` на переходе не собирать.
- `tourHeadLight` — только доп. фонарь экскурсии на потолке над игроком. Не вместо ламп комнат и не вместо окон.
- Солнце — направленные тени снаружи днём. Карта 4096, орто ±40 м вокруг центра участка (тексель ≈ 2 см), фильтр PCF, `radius` 0.4, `normalBias` 0.015. Рамы панорам гостиной (нижние бруски и второй свет) кидают тень в эту карту; потолок и зашивка второго света тоже. Рисунок рам на полу есть со снятой крышей, с надетой и в экскурсии — солнце одно и то же. Густота тени (`sun.shadow.intensity`) растёт с высотой: полдень самый тёмный, рассвет и закат бледные, ниже горизонта 0. Под крышей до пола не доходит. Оконные Spot и дневной `alwaysCeiling` приглушены, чтобы не высвечивать эту тень. Ночью улица — только outdoor Spot + night-shadow на навесе/террасе.

### Изоляция вариантов (иначе «свет из чужого окна»)

Все планы домов лежат в **одних мировых координатах**. Лампа «Прихожая» варианта 2 может стоять ровно в зоне восточного окна мастер-спальни 3.1d.

- У каждой группы ламп должен быть `userData.variantId` (`variantIdForLightBucket`: обход **родителей** bucket до корня варианта). `buildVariantD` — вложенный `houseGroup`: без обхода id=`null` → лампы всегда visible.
- A / A2: на `houseGroup` ставить `variantIdHint` (`v2` / `d2`).
- `syncRoomLightGroupsVisible`: чужой вариант — `group.visible=false`, у ламп `intensity=0` / `visible=false` / слой 31. Three.js считает Spot по **visible+layers**, не по intensity: «выключенный» 1e-4 всё равно раздувает `NUM_SPOT_LIGHTS` (Android / SwiftShader → useProgram invalid).
- Свои лампы возвращает `contributeRoomLamp` / `setRoomLightLayer` + `roomLampDistance` в `syncInteriorLights` (не оставлять на 31 после смены варианта).
- **IS_LITE** (Android / coarse / SwiftShader·llvmpipe): без shadow map и PMREM; бюджет Spot ≈ `LITE_MAX_DAY_SPOTS` (6) + `LITE_MAX_ROOM_SPOTS` (8); B/C/Д2 на старте не собираются (`bootWants` / `ensureLiteDeferredVariant`). ПК с встроенной GPU (Intel UHD и т.п.) — обычный путь, не lite.
- Ночной «встречный свет у окна» при погашенных оконных Spot — почти всегда **чужой потолочный** другого варианта, не луна и не плафон этой комнаты. Диагностика: `/api/debug-dump` → `data/debug-light-dump.json`.

### Прочее

- **Диск земли** (`far-ground-bottom` / `rim` / `edge`): низ и кайма — лёд; **верх (трава) не перекрывать**. Туман только при камере внутри толщины (`under-disk-fog`), без заливки-крышки под травой. Режим «под диском» (`syncDiskWorldLayers`): вход ≈ `GROUND_BOTTOM_Y + 0.18` (у дна внутри толщины), не сразу под травой — иначе низкий орбит прячет дом; в `aboveWorldRoots` обязательно `tourFurnitureBucket`, иначе мебель остаётся на чёрном.

## Настольные предметы

`seat: "table"` в каталоге (монитор, принтер, клавиатура, посуда, ваза) после загрузки сажается низом на столешницу под своим центром (`seatAllTabletopItems`). Сохранённый `z` для них не высота стола. Столешница — группы S/P/J, имя «стол», кухонные тумбы и острова. Нет стола под центром — высоту не меняем.

## Проход в экскурсии

Непроходимы как стены — позиции с `blockWalk: true` в `furniture/catalog.json` (в маске наравне со стенами). По умолчанию так помечены **W** шкафы, **L** стеллажи, **G** гардеробы, **H** кухня. **K — кровати, их проходят.** В каталоге галочка «Непроходимый» (автор); смена → `PUT /api/furniture-catalog` и пересчёт nav-mask.

### Алгоритм хода (`tour-nav-mask.js`)

Единственный источник проходимости в туре — растровая маска + SDF. Рельсы/GAP по полигонам **не** задают ход (`tour-d2.js` → `slide()` → `mask.move`).

| Параметр | Значение | Смысл |
| --- | --- | --- |
| `NAV_CELL` | 0.03 м | Ячейка сетки (точка) |
| `NAV_RADIUS` / clearance | 0.10 м | Изокривая контакта (нельзя ближе) |
| `SDF_SMOOTH_PASSES` | 5 | Box-blur SDF: скругление углов/узких мест, не «10 см от зубчатой границы» |
| `MOVE_SUB` | 5 | Подшаги внутри chunk |

Поток кадра:

1. Закраска непроходимого (стены / `furn-wall` / видимые `car`) без dilate.
2. EDT → SDF (+ свободно, − внутри) → blur.
3. `move` / `moveOnce`: если цель свободна (`sdf > clearance`) — полный wish; иначе огибание.
4. Скольжение: вычесть из wish нормальную составляющую внутрь; `|v| = |wish| · max(proj, crawl)`; шаг по касательной + `snapToSkin` на изокривую clearance. Касательная только при `t·wish ≥ 0` (отклонение ≤ 90°). Против wish — стоп, не ход назад вдоль другой стены тупика.
5. На «лобе» / шумной нормали — пробовать crawl `±T`, но только кандидатов с `t·wish ≥ 0` (ранний head-on `break` запрещён: иначе стоп при ещё скользящем угле у окна). Обратную касательную не брать.
6. **`lastT` между кадрами** (`hasSlideT`): без этого crawl каждый кадр flip → пинг-понг на месте.
7. Глубоко внутри solid (`sdf ≪ 0`) — полный wish (выход); снаружи войти в solid нельзя.

Коллизии машин:

- В маску только **живые видимые** holders: `parent` есть, `shownNode`, цепочка доходит до `scene`.
- Orphan/detached holder даёт `shownNode=true` и фантомный AABB в комнате — отсекать.
- `car` **никогда из localStorage**; ключ кэша `house-light-walk-v6:*` (foot/furn можно кэшировать). Старт тура не подставляет `cached.car`.

Файлы: `tour-nav-mask.js`, вызов из `tour-d2.js` (`slide` / `debugSlide` / `debugSampleSdf`). Тесты: `scripts/test-nav-mask.mjs`. После правок поднять `?v=` у `tour-nav-mask` → `tour-d2` → `app.js` / `index.html`.

## Первый кадр мебели

Не включать все предметы одним кадром, пока текстуры не залиты. `warmPlacedTextures` порциями, пока мебель скрыта. Шейдеры — `compileObjectsSliced`: кусками по мешу, с отдачей ввода, `targetScene` — сцена дома (не группа мебели: без ламп программы чужие, и первый кадр собирает их заново). `renderer.debug.checkShaderErrors = false`: иначе `getProgramInfoLog` на первом кадре синхронно ждёт линковку. После правок JS поднять `?v=` у импорта в `app.js` и `app.js?v=` в `index.html`.

## Формат моделей (обязательно)

1. Один файл **`.glb`** на объект (не мультифайловый `.gltf` + textures/).
2. После добавления сырого GLB прогнать:

```bash
node house-light/scripts/optimize-glb-assets.mjs
```

- Мебель/топочная: `optimize` (meshopt + webp; **`--join false --simplify false --instance false`** — иначе полки сливаются (G03) или unit-меши ±1 ломают посадку (G01)).
- **Машины — только gentle** (dedup/prune/meshopt, без simplify и webp): иначе ломается `KHR_materials_pbrSpecularGlossiness` (пятна на кузове, пропавший блеск). Исходники машин: `house-plot/models/` или git `b1e4dc3`.
- В конце optimize **всегда** вызываются `bake-furniture-meta.mjs` → `furniture/model-meta.json` и `pack-furniture-glb.mjs` → `furniture/furn-pack.bin` + `furn-pack.json` (HLFP v1).

3. В GLB должны быть (после bake): `EXT_meshopt_compression`, обычно `EXT_texture_webp`, `KHR_mesh_quantization`.
4. Рантайм без MeshoptDecoder **не откроет** сжатые модели.

Ожидаемый порядок размера: стул/стол ~0.2–1 MB, машина ~1–3 MB. Каталог целиком ~20 MB после bake (не ~200 MB сырых). Pack ≈ сумма GLB (~35 MB) — один HTTP вместо N.

**HLFP pack (быстрый кэш):** контейнер сырых meshopt-GLB из `catalog.json`. Рантайм: `ensureFurnPack()` → один fetch `furn-pack.bin` → Cache Storage (`house-furn-glb-v1` по `fileUrl`) + `packBufMap`; `warmEntireCatalog` парсит все модели. `FURN_GLB_V` в `furniture-tour-place.js` и `GLB_V` в `pack-furniture-glb.mjs` держать синхронно. Поштучные `.glb` — источник правды; pack — доставка. Без pack — fallback на per-file fetch.

**Старт / экскурсия (perf):** тяжёлые варианты D3+/3.1* — `ensureHeavyVariant` (лениво). Коллизии/двери/hit-цели экскурсии — реестры при сборке (`footByGroup`, `tourHitMeshes`, `tourDoorLeaves`), walk-снимок в `localStorage` (`house-light-walk-v6:*`, без `car`). Не `scene.traverse` на вход в тур. **Nav EDT:** `prewarmNav` **под busy** в конце `setVariant` («Навигация…»), не в idle после клика. При влёте на `startTour` маску не строить, если prewarm готов. Иначе `applyDeferredNav` только через `setTimeout`/`rAF` **после** paint. Sync EDT в rAF/на клике → longtask и «дом пропал на секунды». **Влёт с крышей:** не заходить в `atRoofEdge` на высоте (камера под кровлей → «дом пропал»); срыв в падение **снаружи** контура. Плюс `rayHitDist` по стенам/кровле. **Near:** с орбиты не ставить `camera.near=0.02` сразу — `polygonOffset` травы/стен при far/near≈45000 съедает depth («пропали трава, забор, дом», камера на месте). `syncTourCameraNear` **после** `activeTour().start` (чтобы `entryFlight` был уже true): далеко ≥0.18, у пола 0.02. Тени в экскурсии **вкл.**, `shadowMap.autoUpdate = false` и у каждого источника `shadow.autoUpdate = false`. Обновление — очередь: один источник на кадр, только когда нет взгляда и шага (`pumpOneTourShadow`). Полный `needsUpdate` всех карт в кадр хода не ставить. Постановка в очередь при сдвиге камеры ≥~15 см или раз в ~1.6 с (стоя — ~3.2 с). Экскурсия не меняет число видимых Spot: `assignTourDaylightPool` не вызывается (смена `NUM_SPOT_LIGHTS` пересобирает шейдеры). Кнопка «Экскурсия» сначала показывает бар и клеит мебель по кадрам (`requestTour` → `tour-static-batch` pump ~12 мс), влёт (`startTour`) только после 100%. Повторный клик на баре отменяет склейку. Выход из тура возвращает отдельные меши. Ночь — по-прежнему `assignNightShadowSpots`. `syncTourCameraNear`: у пола near 0.02 только при y≲1.72; выше — ≥0.08 + мягче polygonOffset травы. После reveal мебели и когда LOD снова включает cast — `shadowMap.needsUpdate`. **Не** менять DPR в туре. **Не** `diskWorldSide=below` в туре. Не `applySun`/синхронный rebake в `startTour`. Прогрузка в фоне: MessageChannel при `hidden`/`!hasFocus`. Скрытые варианты: `matrixAutoUpdate = false`. F2 — оверлей FPS.

## Куда класть файлы

| Тип | Путь | Регистрация |
| --- | --- | --- |
| Мебель | `house-light/furniture/models/{ID}.glb` | запись в `furniture/catalog.json` + **пересчёт `model-meta.json`** + **pack** |
| HLFP pack | `furniture/furn-pack.bin` + `furn-pack.json` | `scripts/pack-furniture-glb.mjs` (после optimize/bake) |
| Метагабариты / lastPose | `house-light/furniture/model-meta.json` | `scripts/bake-furniture-meta.mjs`; API `/api/furniture-meta` |
| Машина | `house-light/models/{name}.glb` | `addParkedModel({ url: "./models/…" })` в варианте / `app.js`; добавить путь в `CARS` в `scripts/optimize-glb-assets.mjs` |
| Топочная (детали) | `house-light/topochnaya/models/*.glb` | `topochnaya-v3.js` + bake в `optimize-glb-assets.mjs` |
| Топочная в 3.1d | содержимое без shell | `buildTopochnayaV3({ embed, room })` + `rotation.y = yaw(plan+x) + π` через `planDeltaToWorld` (не мировые оси и не mirrorX); `V31D_TOPO_CLEAR`, дверь на восток, окно на север |

ID мебели: буква группы + номер (`C04`, `P03`). Группы — массив `groups` в `catalog.json`.

### Запись каталога

```json
{
  "id": "C99",
  "group": "C",
  "name": "Стул …",
  "file": "models/C99.glb",
  "cm": [45, 50, 90],
  "blockWalk": true,
  "license": "CC0",
  "source": "https://…"
}
```

`cm` = ширина × глубина × высота в **см** (целевой габарит при посадке; модель масштабируется `min(cm/native)`).  
`blockWalk` (опционально) — непроходимый в экскурсии; пишется в nav-mask вместе со стенами. Без поля — проходимый (кроме запасного fallback по группам W/G/H/L, если флаг ещё не проставлен).

Раскладка варианта: `house-light/data/furniture/{variant}.json` — инстансы с `uid`, `id`, `file`, `cmW/cmD/cmH` (метры), `x/y/z`, `yaw`, `sx/sy/sz`, `mirror`, `wall`.

## model-meta.json (габариты + lastPose)

Файл: `house-light/furniture/model-meta.json`.

**Назначение:** один раз измерить нативный AABB каждой модели и не пересчитывать в браузере при каждой вставке; там же хранить последнюю трансформацию для повторной вставки.

```json
{
  "v": 1,
  "updated": "ISO-8601",
  "models": {
    "T01": {
      "file": "models/T01.glb",
      "catalogCm": [43, 74, 93],
      "fit": 0.995,
      "fittedM": { "w": 0.43, "d": 0.737, "h": 0.927 },
      "nativeM": { "w": 0.432, "d": 0.741, "h": 0.932 },
      "nativeMin": [-0.216, 0, -0.456],
      "nativeMax": [0.216, 0.932, 0.285],
      "nativeCenter": [0, 0.466, -0.085],
      "seatOffset": [0, 0, 0.085],
      "feetY": 0,
      "lastPose": { "sx": 1, "sy": 1, "sz": 1, "mirror": false, "mirrorZ": false }
    }
  }
}
```

| Поле | Смысл |
| --- | --- |
| `nativeM` / `nativeMin` / `nativeMax` / `nativeCenter` | Габарит **видимых** мешей в метрах (bake `robustSceneBounds`, не сырой scene AABB) |
| `seatOffset` | `position` при `scale=1`, чтобы низ был в y=0 и центр XZ в нуле |
| `feetY` | `nativeMin.y` до посадки (обычно ~0) |
| `fit` / `fittedM` | масштаб к `catalogCm` и габарит после fit (без sx/sy/sz) |
| `lastPose` | последние `sx/sy/sz/mirror/mirrorZ` после Enter — следующая вставка сразу с ними |

Рантайм: `fit` + `seatOffset*fit` из meta; wrap = `lastPose`; инстансный `cmW` **не** брать для fit (там часто впекан sx). Высота `z` сохраняется; snap только поднимает из пола.

### Когда пересчитывать габариты

```bash
# все модели из catalog.json (lastPose сохраняется)
node house-light/scripts/bake-furniture-meta.mjs

# одна модель
node house-light/scripts/bake-furniture-meta.mjs --id V01
```

Также автоматически в конце `optimize-glb-assets.mjs`.

**Обязательно** после добавления/замены любого `{ID}.glb`: optimize → bake meta (или полный optimize-скрипт). Не оставлять модель без записи в `model-meta.json`.

### Агент: всегда перепроверяй габариты

Любая задача про мебель / GLB / каталог / «кривой размер» / вставку — **не доверять** уже лежащим `cm` и `nativeM` без проверки.

1. Прогнать `selectVisibleParts` / `unionVisibleBounds` по мешам модели (или bake `--id`) и сравнить с `catalog.json` `cm` и `model-meta.json` `nativeM`.
2. Если расхождение заметное (особенно одна ось раздута ручкой/`brace`/хелпером ±1 м) — поправить логику bounds при необходимости, **переbake**, выровнять `cm` под `nativeM` (тонкое стекло: глубина ≥ `ceil(native·100)` см, иначе `fit` сжимает).
3. После смены `furniture-visible-bounds.js` — **полный** bake всех моделей + точечная сверка подозрительных id (душа, экраны, угловые шкафы).
4. Не считать задачу закрытой, пока `nativeM` × `fit` ≈ целевой `cm` и во вьювере пятно совпадает с видимым корпусом.

### Рантайм

- `furniture-tour-place.js` грузит meta (`GET /api/furniture-meta`, fallback на статический JSON).
- Fit: `nativeM` + `catalog cm` из meta (без повторного «угадывания» размера).
- Посадка ног: **всегда** `seatModelFeet` + `measureFootBoxPrecise` / `selectFootParts` (все видимые не-хелперы), **не** `seatOffset` из bake и не только корпус-якорь. Иначе quantized GLB или «hanger frame» как body утапливают шкаф (G02/G03) в пол. W×D×H стен — по-прежнему `selectVisibleParts` (корпус без ручек/brace/hanger).
- Fallback замера размера только если id нет в meta.
- После Enter (вставка/правка/копия) `rememberPoseForId` пишет `lastPose` и `PUT /api/furniture-meta` (сервер мержит, не затирая `native*`).
- Повторная вставка того же `id` сразу с последним `lastPose`.

Сервер: `serve-viewer.py` — `GET/PUT /api/furniture-meta` → `furniture/model-meta.json`.

## Габариты, пол и стены (все модели, включая авто)

Константы в `furniture-tour-place.js`:

| Константа | Значение | Смысл |
| --- | --- | --- |
| `FOOT_CLEAR` | **1 см** | низ мебели над полом при посадке / snap / load |
| `WALL_CLEAR` | **1 см** | зазор до стены для мебели **на полу** (пятно, pushOut, ниша) |
| `NICHE_CLEAR` | = `WALL_CLEAR` | рост в нишу не доводит вплотную |
| `WALL_EPS` | ~3 мм | только **mount=wall** (ТВ flush) |
| `FOOT_PAD` | = `WALL_CLEAR` | контур стены в `nearestBlockingFoot` |

1. Источник нативного размера — **`model-meta.json`** (`nativeM` + низ по вершинам).
2. Посадка Y: **`measureLowestMeshY`** (все видимые меши), не корпус-якорь и не AABB. Иначе вешалка/фильтр → шкаф в полу. Пол дома **0.57** (`floorSlab`), не цоколь **0.45**: `sampleFloorY` для `floorSlab`/`walkTop` принимает **|n.y|** (нормаль верха часто перевёрнута); `markHouseFloor` пишет `walkTop`. После load — `stickToFloor` на `sampleFloorY + FOOT_CLEAR`. **Не** сдвигать XZ от стен при load (AABB повёрнутого шкафа → ложные 30–40 см).
3. 1 см до стены — при движении/росте (`WALL_CLEAR` / `NICHE_CLEAR`), `FOOT_PAD` ≈ 2 мм (не дублировать clear).
4. OBB для стен в правке: корпус (`selectVisibleParts`).
5. `baseSize` / `cmW/D/H` — после fit, без wrap `sx/sy/sz`. Каталог **Y (Авто)** тоже.

При правках коллизий/посадки править `furniture-tour-place.js`, не подгонять `cm` в JSON «с запасом».

## Рантайм загрузки

Loader + decoder (все три места):

- `furniture-tour-place.js` — сцена / расстановка
- `furniture-catalog.js` — превью каталога
- `app.js` — `gltfLoader` для машин

```js
import { MeshoptDecoder } from "./vendor/meshopt_decoder.module.js";
loader.setMeshoptDecoder(MeshoptDecoder);
```

Кэш: `Map file → Promise<scene>`; инстансы через `scene.clone(true)` (геометрия шарится).

Воркер `glb-parse-worker.js` / `glb-parse-client.js` собирает материалы как `MeshStandardMaterial`. Стекло душа V05/V06 (`Clear glass`) делать прозрачным (`opacity` ≈ 0.28, без записи глубины), иначе кабина глухая. Настоящий `transmission` не включать: он рисует всю сцену второй раз, кадр падает примерно до 20 FPS. Зеркала W09/W10 и круглое зеркало M01 — `prepareMirrorFurniture`: metalness≈1 и локальный `envMap`, без `scene.environment`. Без env зеркало чёрное. `envMapIntensity` держать около 1: выше, без tone mapping, отражение клипуется в белый и шкаф светится как лампа. У зеркальных мешей пересчитывать нормали (`computeVertexNormals`): у M01 исходные нормали гранёные, в правке круг читается многоугольником, а в экскурсии tour-batch из‑за `mirrorZ` нормали пересчитывал и круг был ровный. Зеркала не клеить в `tour-static-batch`. Плоское отражение комнаты и фигуру экскурсии не ставить: повторный кадр сцены клинит вкладку и полосу «Свет ночи».

При загрузке раскладки / undo-restore: сначала `warmModelFiles(uniqueFiles)` (`Promise.all`), потом `spawnRecord` — не грузить уникальные GLB строго по одному.

URL мебели: `./furniture/` + `file` из каталога (`fileUrl`).

После правок JS поднять `?v=` у модуля в `app.js` и `app.js?v=` в `index.html`. После смены API — перезапуск вьювера.

## Добавление новой мебели (чеклист)

1. Положить сырой `{ID}.glb` в `furniture/models/`.
2. Добавить item в `furniture/catalog.json` (`id`, `group`, `name`, `file`, `cm`, license/source).
3. `node house-light/scripts/optimize-glb-assets.mjs` (optimize + **bake model-meta**).
4. Убедиться, что в `furniture/model-meta.json` есть запись `{ID}` с `nativeM` / `nativeMin` / `nativeCenter`.
5. Проверить во вьювере: каталог (M) → вставка → Enter; повторная вставка того же id с тем же масштабом/зеркалом; орбита ЛКМ и зум колесом после клика.
6. Не оставлять мультифайловые папки `.gltf`/textures — только плоский `.glb` в `file`.

## Добавление машины (чеклист)

Машины — обычные позиции каталога (группа **Y**), редактируются как мебель (M / E / стрелки).

1. Положить `.glb` в `house-light/models/` (gentle optimize в `CARS` у `optimize-glb-assets.mjs`).
2. Симлинк в каталог: `furniture/models/Y0N.glb` → `../../models/….glb`.
3. Запись в `furniture/catalog.json`: `group: "Y"`, `"car": true`, `cm` = ширина × длина × высота (см), `file: "models/Y0N.glb"`.
4. `node house-light/scripts/bake-furniture-meta.mjs --id Y0N` (или полный bake).
5. Материалы: `car-prepare.js` → `prepareCarModel` (вызов из `loadModel` для Y01/Y02).
   Цвета кузова **зафиксированы**, не брать из GLB: Coolray `0x3a3e44` на **оба** `carpaint` и `carpaint_second` (крыша), Mazda `0x6e675e` (без map). Mazda: скрыть люк `Component_100/101/102` + `patchMazdaSunroofHole`.
6. Позу парковки — в `data/furniture/{variant}.json`, **не** `addParkedModel` в variant-31d (устарело для 3.1d). Другие варианты пока могут звать `addParkedModel` до миграции. Колёса сажать по вершинам шины (`carTireMinY`), не по AABB: у Mazda повёрнутое колесо даёт короб на ~15 см ниже протектора, и быстрый seat поднимает машину над плиткой. Зазор `FOOT_CLEAR` 1 см — только мебель; у Y01/Y02 шина на верхе плитки (0).
7. MeshoptDecoder обязателен.

## Внутренняя отделка (крыша / экскурсия)

`syncInteriorSurfaces` в `facade-styles.js`, вызов `refreshInteriorSurfaces` из `app.js` (крыша, тур, фасад, смена варианта).

| Режим | Стены `finish=wall` | Пол `floorSlab` | Подложка `furniturePlan` |
| --- | --- | --- | --- |
| Стены | Снаружи | Изнутри дома |
| --- | --- | --- |
| Контур ~0.40 м (`wallOutward`) | фасадный стиль | беж (`uInteriorBeige` по нормали) |
| Перегородки ~0.12 м (`interiorWall`) | беж | беж |

Плитка пола при крыше; подложка со снятой. UV плитки — `planDeltaToWorld`. Со снятой крышей плита пола (`floorSlab`) без `polygonOffset`: большой увод в глубину на скользящем угле прячет пол за цоколь, и подложка читается тёмно-серой. Чертёж держится выше плиты на 2 мм и своим отрицательным `polygonOffset`. Выход из тура возвращает `camera.near` не ниже 0.35. Зашивка под входной дверью 3.1* (`cladBand`) не поднимается до верха плиты пола: низ проёма там на высоте пола, общая плоскость с крыльцом даёт мерцание полоски облицовки. Оконная рама 3.1d одной толщины сверху, снизу и по сторонам. Низ бруска на 12 мм ниже подоконника, стена под бруском ещё на 4 мм ниже, стекло на 3 мм выше верха бруска, грань подоконника на 4 мм от грани рамы — иначе сверху под углом низ рамы мерцает двумя серыми: верх бруска совпадал с низом стекла, верх стены проходил сквозь раму, а боковая грань бруска совпадала с гранью подоконника. Выход из восточного крыла 3.1d во двор: порог закрыт плитой пола на всю толщину стены, иначе в проёме канава до цоколя.

## Управление (осмотр без крыши)

Редактирование мебели: только осмотр, крыша снята (`canEditFurniture`). В экскурсии — нет.

| Ввод | Поведение |
| --- | --- |
| ЛКМ по мебели | Выделить; **не** глотать событие — OrbitControls вращает сцену |
| Shift/Ctrl+ЛКМ | Мультивыбор / группа |
| ЛКМ в пустоту | Снять выбор; орбита |
| Колесо | Зум камеры (орбита); при вставке мебель колесом не масштабирует |
| M | Каталог |
| E / C / X | Правка / копия / удалить выделенное |
| H | Равная высота группы (эталон = самый высокий; остальные — высота и низ/верх по нему) |
| J | Равная ширина группы (к самому широкому; далее `[`/`]` меняют вместе) |
| Insert / Delete | Зеркало право-лево / перед-зад (не удаление) |
| Enter / Esc | Фиксация / отмена режима |
| ←↑↓→, Home/End, PgUp/PgDown, `[` `]`, `-` `=` | Двигать / вращать / поднимать-опускать / ширина / высота |
| У стены + PgUp | Автоприжим к стене и подъём вдоль неё; стрелка от стены — снова на пол; вдоль стены — упор в боковые (3 нажатия / удержание → проход), как на полу |
| `<` `>` (Comma/Period, IntlBackslash) | Равномерный масштаб ±5% (лимит **0.15…8**) |
| `[` `]` / `-` `=` | Ширина / высота (тот же лимит 0.15…8) |

При **увеличении** ширины/масштаба: рост уходит в свободную сторону; упор в обе стены — ниша с зазором **`WALL_CLEAR` / `NICHE_CLEAR` = 1 см**. Не `pushOut` после роста; `ensureNicheClearAlong` дожимает 1 см. Уже стоящая мебель при load проходит `ensurePlacedClearances`.

`settleGrowthAgainstWalls`: ужимать **только оси, выросшие на этом шаге**. Ширина (`BracketLeft`/`Right` → `sx` или `sz`) не должна менять `sy`/другую ось; равномерный `Comma`/`Period` — все три. Не сгонять группу в изотропный scale после ужима.

**Группа как один объект:** при входе `alignGroupYawToRoot` (yaw на `ghostRoot`, wraps ≈ без относительного yaw) → `[`/`]`/`-`/`=`/`</>`/зеркало через `ghostRoot.scale` (единый affine). Без yaw на wraps non-uniform scale не даёт shear/ромбов. Ось ширины = `bracketViewAxis(ghostRoot.rotation.y)`.

### Горячие клавиши — только физические (`event.code`)

В `furniture-tour-place.js` **нельзя** вешать действия на `event.key` / символ / раскладку. Только `event.code` (физическая клавиша). Раскладка RU/US не должна влиять.

| Действие | `event.code` |
| --- | --- |
| Масштаб −5% / +5% | `Comma` / `Period` (клавиши `<` `>` на US); также `IntlBackslash` / `Backslash` (ISO `<>|` у левого Shift: без Shift −, с Shift +) |
| Ширина −/+ | `BracketLeft` / `BracketRight` (`[` `]`) |
| Высота −/+ | `Minus` / `Equal` (`-` `=`) |
| Равная высота группы | `KeyH` (`H`) — эталон = max mesh world-Y; остальные `scale.y *= etalon/h`; Enter пишет локальный `sy` (не decompose) и сажает на пол |
| Равная ширина группы | `KeyJ` (`J`) — эталон = max `cmW×\|sx\|`; эталон не трогаем; всем `scale.x`; L/R на плоскости только если mid уже в слое эталона (ряд не слипать) |

Повторная вставка того же `id` — `lastPose` из `model-meta.json` (`sx/sy/sz/mirror/mirrorZ`).

### Габариты = только видимые детали (любая модель)

Общая логика: `house-light/furniture-visible-bounds.js` → `selectVisibleParts` / `unionVisibleBounds`.

1. Невидимые / без шейдинга / `shadow|collision|helper|proxy` — вне габарита.
2. Якорь — **корпус** по имени (`glass|screen|tray|enclosure|panel|case|leg|…`); ручки/`brace`/`pull`/`grip` — не корпус.
3. При наличии корпуса фурнитуру в AABB **не** включают (иначе walk-in V06 получает глубину ~75 см из AABB растяжки, закрытая V05 — +3 см от door pull).
4. Безымянные ±1 м / blob ~2×2 и всё, что сильно раздувает якорь — отбросить.
5. Bake (`bake-furniture-meta.mjs`) и рантайм используют один алгоритм; `strip-furniture-junk-meshes.mjs` вырезает хелперы из GLB.

Нельзя брать сырой scene AABB. После смены логики — полный bake `model-meta.json` и поправить `catalog.json` `cm` под новый `nativeM` (тонкое стекло: глубина ≥ ceil(native·100) см, иначе `fit` сжимает модель).

Вставка из каталога: фаза `aim` (призрак за мышью) → клик или Enter → `tune` → Enter фиксирует. Только клик фиксации aim **съедает** pointerdown (орбита с этого клика не стартует).
**Aim всегда на пол** (`placeGhostOnFloorAtPointer` / `pointerFloorXZ`): луч ∩ горизонтальная плоскость пола → XZ; Y только `sampleFloorY + FOOT_CLEAR`. Стены/мебель/перевёрнутая нормаль плиты не дают Y и не клеят на стену. `mount=wall` только после PgUp (ТВ), не с луча при вставке.

`blocksOrbit()` всегда `false`. Орбита блокируется лишь пока открыт каталог (`syncFurnitureOrbitLock` в `app.js`).

Capture `pointerdown` на canvas: `onPointerDown` → `stopImmediatePropagation` **только** если вернул `true` (фиксация aim). Выбор возвращает `false`.

## Что не трогать без нужды

- Дневные оконные споты и ночные потолочные в центрах комнат — не гасить, не переносить на камеру. См. раздел «Свет внутри».
- Геометрию дома через GLB — её нет; правки в `variant-*.js` / `geometry.js`.
- Сырые несжатые GLB в репозиторий — только после optimize.
- Отключение MeshoptDecoder «для совместимости» — сломает bake.
- `stopImmediatePropagation` на обычном выборе мебели — снова заблокирует орбиту.
- Ручное затирание `lastPose` в `model-meta.json` при bake — скрипт сам сохраняет старые позы.

## Связанные скилы

- `house-light-viewer` — запуск HTTP-вьювера (после смены `serve-viewer.py` — перезапуск).
- `topochnaya-draw` — топочная V3 (отдельные правила труб/подписей).
