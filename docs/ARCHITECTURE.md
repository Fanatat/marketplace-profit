# Архитектура учёта прибыли на маркетплейсах

> Проект полной системы. Что из него есть в прототипе — раздел 5 и [README](../README.md).

## 1. Обоснование архитектурного подхода

Для внутренней ERP/аналитической платформы товарного бизнеса на маркетплейсах выбран **модульный монолит (Modular Monolith) с чёткими границами доменов**, единой канонической моделью данных (Canonical Data Model) и асинхронной шиной событий на базе паттерна **Transactional Outbox**.

Почему именно этот подход, а не микросервисы или скрипты вокруг таблиц:

1. **Строгая транзакционная консистентность финансов и склада.** Расчёт себестоимости по FIFO, фиксация продажи и обновление остатков должны выполняться в рамках единой ACID-транзакции (с сериализацией по `product_id`). В микросервисной архитектуре на старте это приводит к распределённым сагам, расхождению остатков и дорогой эксплуатации.
2. **Единый источник правды (Single Source of Truth).** Ozon и Wildberries используют разные сущности, идентификаторы (`product_id`, `sku`, `offer_id`, `nmId`, `chrtId`, `srid`) и форматы финансовых отчётов. Каноническое ядро (`products` + `marketplace_listings` + финансовый леджер) изолирует бизнес-логику от специфики площадок.
3. **Готовность к модульному росту без переработки ядра.** Границы доменов (`Catalog`, `Inventory & FIFO`, `Sales & Ledger`, `Ingestion`, `Reporting`) зафиксированы на уровне интерфейсов и доменных событий (`outbox_events`). При росте нагрузки любой домен (например, коннекторы сбора или ИИ-агенты) выделяется в отдельный воркер/сервис без изменения схемы ядра.
4. **Иммутабельность и аудируемость.** В управленческом и складском учёте нельзя «тихо перезаписывать» историю. Сырые ответы API сохраняются в `raw_marketplace_events`, финансовые поправки отражаются корректирующими проводками, а FIFO-аллокации версионируются.

---

## 2. Схема архитектуры системы

```mermaid
flowchart LR
    subgraph EXT ["Внешние площадки"]
        OZ["Ozon Seller API"]
        WB["Wildberries API"]
    end

    subgraph ING ["Ingestion Layer (Сбор и нормализация)"]
        SCH["Планировщик и Webhook Receiver"]
        ADP_OZ["Ozon Adapter<br/>(Rate Limit / Retry)"]
        ADP_WB["WB Adapter<br/>(Rate Limit / Retry)"]
        Q["Очередь задач и воркеры"]
        RAW[("raw_marketplace_events<br/>+ sync_cursors")]
    end

    subgraph CORE ["Core Domain (Модульный монолит)"]
        CAT["Catalog & Mapping<br/>products / marketplace_listings"]
        INV["Inventory & FIFO Engine<br/>purchase_batches / sale_batch_allocations"]
        LED["Sales, Returns & Ledger<br/>sales / returns / expenses"]
        OUT[("outbox_events<br/>(Transactional Outbox)")]
    end

    subgraph BUS ["Event Bus"]
        EB["Доставка событий<br/>(на старте — воркер по outbox_events;<br/>брокер — когда модулей станет много)"]
    end

    subgraph ANL ["Analytics / Read Model"]
        DM["Витрины и дневные агрегаты<br/>(Materialized Views / OLAP)"]
        SQL["SQL-отчёты и инварианты"]
    end

    subgraph UI ["API / UI Layer"]
        API["Backend API / BFF"]
        DASH["Дашборд собственника<br/>KPI, фильтры, drill-down"]
        MAN["Ручной ввод закупок,<br/>продаж и корректировок"]
    end

    subgraph FUT ["Будущие модули (подключение по контрактам)"]
        AI["ИИ-ассистент и агенты<br/>(Q&A по P&L, аномалии)"]
        PROC["Планирование автозакупок<br/>(прогноз стокаута)"]
        UNIT["Юнит-экономика и<br/>автоценообразование"]
        ALRT["Алертинг и reconciliation"]
        WMS["Складской WMS<br/>(FBO/FBS/собственный склад)"]
    end

    OZ <--> ADP_OZ
    WB <--> ADP_WB
    SCH --> Q
    Q --> ADP_OZ
    Q --> ADP_WB
    ADP_OZ --> RAW
    ADP_WB --> RAW

    RAW --> CAT
    CAT --> LED
    LED --> INV
    INV --> OUT
    LED --> OUT

    OUT --> EB
    EB --> DM
    DM --> SQL

    SQL --> API
    MAN --> API
    API --> CAT
    API --> INV
    API --> LED
    API <--> DASH

    EB --> AI
    EB --> PROC
    EB --> UNIT
    EB --> ALRT
    EB --> WMS
    DM -. "Read-only витрины" .-> AI
    DM -. "Read-only витрины" .-> PROC
    DM -. "Read-only витрины" .-> UNIT
```

### Ответственность слоёв

* **Ingestion Layer:** забирает данные по расписанию (polling с lookback-окном) и через webhooks, хранит курсоры в `sync_cursors`, складывает неизменяемый сырой JSON в `raw_marketplace_events` и передаёт события в нормализацию.
* **Core Domain:** преобразует внешние ID площадок в канонический `product_id`, регистрирует поступления, продажи, возвраты и расходы, выполняет детерминированное FIFO-списание в `sale_batch_allocations` и в той же транзакции записывает доменные события в `outbox_events`.
* **Analytics / Read Model:** строит денормализованные витрины (P&L по товарам/площадкам/дням, срезы остатков) для мгновенной отдачи в UI без тяжёлых `JOIN` по сырым таблицам.
* **API / UI Layer:** предоставляет собственнику обзорный дашборд, фильтры по периоду и площадке, drill-down до конкретных партий списания FIFO и формы ручного ввода операций.
* **Будущие модули:** подписываются на версионированные события из Event Bus и читают read-only витрины, не получая прямого доступа на запись в таблицы ядра.

---

## 3. ER-диаграмма базы данных

```mermaid
erDiagram
    products ||--o{ marketplace_listings : "маппится на площадки"
    products ||--o{ purchase_batches : "поступает партиями"
    products ||--o{ sales : "продаётся"
    products ||--o{ returns : "возвращается"
    products ||--o{ expenses : "несёт расходы"

    marketplace_listings |o--o{ sales : "источник листинга"

    sales ||--|{ sale_batch_allocations : "списывается по FIFO"
    purchase_batches ||--o{ sale_batch_allocations : "расходуется в продажи"
    sales ||--o{ returns : "имеет возвраты"
    sales |o--o{ expenses : "связанные расходы"
    purchase_batches |o--o{ returns : "партия возврата на склад"

    raw_marketplace_events |o--o{ sales : "порождает продажу"
    raw_marketplace_events |o--o{ returns : "порождает возврат"
    raw_marketplace_events |o--o{ expenses : "порождает проводку"

    products {
        INTEGER id PK "Внутренний ID"
        TEXT sku UK "Канонический артикул"
        TEXT name "Название товара"
        TEXT category "Категория"
        TEXT barcode "Базовый штрихкод EAN-13"
        INTEGER is_active "Активен 1/0"
        TEXT created_at "Дата создания"
    }

    marketplace_listings {
        INTEGER id PK "ID привязки"
        INTEGER product_id FK "Канонический товар"
        TEXT marketplace "ozon | wb"
        TEXT external_product_id "product_id Ozon / nmId WB"
        TEXT external_sku "FBO/FBS SKU или chrtId"
        TEXT offer_id "Артикул продавца"
        TEXT barcode "Баркод на площадке"
        INTEGER is_active "Активен 1/0"
    }

    purchase_batches {
        INTEGER id PK "ID партии"
        INTEGER product_id FK "Канонический товар"
        TEXT batch_code UK "Код партии"
        TEXT source_type "purchase | return_restock | adjustment"
        TEXT received_at "Дата поступления"
        TEXT supplier_name "Поставщик"
        INTEGER quantity_initial "Начальное кол-во"
        INTEGER quantity_remaining "Текущий остаток"
        NUMERIC unit_cost "Закупочная цена за ед."
        TEXT status "active | exhausted | cancelled"
    }

    sales {
        INTEGER id PK "ID продажи"
        TEXT marketplace "ozon | wb"
        TEXT external_order_id "Номер отправления/заказа"
        TEXT external_line_id "ID позиции в заказе"
        INTEGER product_id FK "Канонический товар"
        INTEGER listing_id FK "Листинг площадки"
        TEXT sold_at "Дата и время продажи"
        INTEGER quantity "Продано шт"
        NUMERIC unit_price "Цена продажи за ед."
        NUMERIC gross_amount "Выручка по строке"
        TEXT status "completed | partial_return | returned | cancelled"
        INTEGER is_adjustment "Корректировка 1/0"
        INTEGER parent_sale_id FK "Исходная продажа"
        INTEGER raw_event_id FK "Сырое событие"
    }

    sale_batch_allocations {
        INTEGER id PK "ID аллокации"
        INTEGER sale_id FK "Продажа"
        INTEGER batch_id FK "Партия закупки"
        INTEGER quantity_allocated "Списано шт из партии"
        NUMERIC unit_cost "Себестоимость ед. на момент списания"
        NUMERIC total_cost "Сумма списания"
        INTEGER allocation_version "Версия пересчёта FIFO"
        INTEGER is_active "Актуальная аллокация 1/0"
        TEXT allocated_at "Время расчёта"
    }

    returns {
        INTEGER id PK "ID возврата"
        INTEGER sale_id FK "Исходная продажа"
        INTEGER product_id FK "Канонический товар"
        TEXT marketplace "ozon | wb"
        TEXT external_return_id "ID возврата на площадке"
        TEXT returned_at "Дата возврата"
        INTEGER quantity "Возвращено шт"
        NUMERIC refund_amount "Сумма возврата клиенту"
        TEXT condition "sellable | defective | damaged_in_transit | lost"
        INTEGER restock_batch_id FK "Созданная партия при возврате"
        INTEGER raw_event_id FK "Сырое событие"
    }

    expenses {
        INTEGER id PK "ID проводки"
        TEXT marketplace "ozon | wb"
        INTEGER sale_id FK "Продажа (nullable для общих расходов)"
        INTEGER product_id FK "Товар (nullable для расходов аккаунта)"
        TEXT expense_type "commission | logistics | advertising | storage | penalty | acquiring | return_logistics | other"
        TEXT direction "debit | credit"
        NUMERIC amount "Сумма (>= 0)"
        TEXT incurred_at "Дата начисления"
        TEXT external_tx_id "Внешний ID транзакции"
        INTEGER is_adjustment "Корректировка 1/0"
        INTEGER parent_expense_id FK "Исходная проводка"
        INTEGER raw_event_id FK "Сырое событие"
    }

    raw_marketplace_events {
        INTEGER id PK "ID события"
        TEXT marketplace "ozon | wb"
        TEXT entity_type "order | realization | finance_tx | return | ad_spend"
        TEXT external_id "Внешний идентификатор"
        TEXT event_time "Время события на площадке"
        TEXT payload_json "Сырой JSON ответа API"
        TEXT payload_hash "SHA-256 от payload_json"
        TEXT processing_status "pending | processed | failed | skipped"
        TEXT received_at "Время получения"
    }

    sync_cursors {
        INTEGER id PK "ID курсора"
        TEXT marketplace "ozon | wb"
        TEXT entity_type "Тип сущности"
        TEXT cursor_value "Токен пагинации / rrd_id / since"
        TEXT last_synced_from "Начало последнего окна"
        TEXT last_synced_to "Конец последнего окна"
        INTEGER lookback_days "Глубина перепроверки (дней)"
        TEXT status "idle | running | failed"
        TEXT updated_at "Обновлено"
    }

    outbox_events {
        INTEGER id PK "ID outbox-записи"
        TEXT aggregate_type "sale | batch | return | expense | fifo_recalc"
        INTEGER aggregate_id "ID агрегата"
        TEXT event_type "sale.recorded.v1 и т.д."
        TEXT payload_json "Тело доменного события"
        TEXT status "pending | published | failed"
        TEXT created_at "Время записи"
        TEXT published_at "Время публикации"
    }
```

---

## 4. Ключевые механизмы работы системы

### 4.1. Связь товаров, партий, продаж и расходов (FIFO и канонический SKU)

* **Разделение внутреннего и внешнего идентификаторов.** Один товар в `products` (например, `SKU-A`, «Товар А») может иметь произвольное число записей в `marketplace_listings`: на Ozon это `product_id = 1489201` / `offer_id = "OZ-A-01"`, на WB — `nmId = 89234112` / `chrtId = 14420190`. При загрузке продажи адаптер ищет запись в `marketplace_listings` и присваивает продаже канонический `product_id`. Все отчёты и списания ведутся исключительно по каноническому `product_id`.
* **Многопартийные закупки и материализация FIFO.** Каждое поступление фиксируется строкой в `purchase_batches` с датой `received_at`, объёмом `quantity_initial` и закупочной ценой `unit_cost`. В момент проведения продажи FIFO-движок выбирает незакрытые партии товара в строгом детерминированном порядке `(received_at ASC, id ASC)` и создаёт одну или несколько записей в `sale_batch_allocations`.
* **Пример списания:** Товар А поступил 01.12 (1 шт × 800 ₽) и 03.12 (3 шт × 1 000 ₽). Продажа 05.12 на Ozon (2 шт × 1 500 ₽) создаёт в `sale_batch_allocations` две строки: `1 шт × 800 ₽` (из партии 01.12) и `1 шт × 1 000 ₽` (из партии 03.12), итого `COGS = 1 800 ₽`. Следующая продажа 06.12 на WB (1 шт) списывает `1 шт × 1 000 ₽` из остатка партии 03.12.
* **Почему `sale_batch_allocations` обязательна как отдельная таблица:**
  1. Убирает необходимость пересчитывать FIFO с начала истории при каждом открытии отчёта.
  2. Гарантирует сквозной аудит: собственник кликает на любую продажу и видит точный состав партий, из которых сложилась её себестоимость.
  3. Изолирует расчёт себестоимости от фильтра периода в UI: если пользователь смотрит период `06.12–07.12`, продажа от `06.12` всё равно сохраняет корректную себестоимость `1 000 ₽` (а не ошибочно «пересписывает» уже закрытую партию от `01.12` за `800 ₽`).
* **Привязка расходов.** Расходы в `expenses` поддерживают три уровня гранулярности: привязка к конкретной продаже (`sale_id IS NOT NULL` — комиссия, логистика доставки), к товару и площадке (`sale_id IS NULL, product_id IS NOT NULL` — реклама по SKU, платное хранение) или к площадке в целом (`sale_id IS NULL, product_id IS NULL` — штрафы/услуги кабинета с последующим распределением по выбранному правилу `allocation_method`).

### 4.2. Обработка обновлений данных маркетплейсов задним числом

Ozon и Wildberries регулярно корректируют данные за прошлые недели: пересчитывают логистику по фактическим габаритам, проводят сторно отменённых доставок, доначисляют удержания или корректируют еженедельный отчёт реализации (WB).

Система обрабатывает такие изменения в три этапа:

1. **Raw-лог с обнаружением изменений (Content Hashing).** Воркер регулярно перечитывает скользящее окно (`lookback_days = 14..30`). Для каждого объекта считается `payload_hash = SHA256(canonical_json)`.
   * Если пара `(marketplace, entity_type, external_id, payload_hash)` уже есть в `raw_marketplace_events` — событие игнорируется (идемпотентный skip).
   * Если `external_id` известен, но `payload_hash` новый — сохраняется новая версия сырого события и запускается обработчик диффа.
2. **Иммутабельный финансовый леджер (Append-Only Adjustments).** Исторические строки в `expenses` и `sales` за закрытые периоды не перезаписываются `UPDATE`-ом. Вместо этого вычисляется дельта и создаётся корректирующая запись (`is_adjustment = 1`, `parent_expense_id` / `parent_sale_id`). Для уменьшения расхода используется `direction = 'credit'` при сохранении инварианта `amount >= 0`. Это сохраняет полную трассируемость для сверки с бухгалтерией и старыми выгрузками.
3. **Контролируемый версионированный пересчёт FIFO.** Если задним числом изменились количество продажи, отмена заказа или дата/цена закупочной партии по товару `P` с самой ранней затронутой датой `T_min`:
   * Берётся транзакционная блокировка по товару `P` (в PostgreSQL — `pg_advisory_xact_lock(product_id)`).
   * Находятся все продажи товара `P` с `sold_at >= T_min` и все активные аллокации для них.
   * Предыдущие аллокации помечаются `is_active = 0` (сохраняются для аудита), а для новых выставляется `allocation_version = prev_version + 1`.
   * Остатки затронутых партий восстанавливаются на момент перед `T_min` и последовательно пересчитываются до текущей даты.
   * В `outbox_events` публикуется событие `fifo.recalculated.v1` с диапазоном дат `[T_min, now]` для точечной пересборки аналитических витрин.

### 4.3. Интеграция с API Ozon и Wildberries

Интеграционный слой построен вокруг единого контракта `MarketplaceConnector`, скрывающего различия площадок:

* **Ozon Seller API:**
  * Продажи/отправления: `/v2/posting/fbo/list`, `/v3/posting/fbs/list` (пагинация по `offset` + фильтр `since/to`).
  * Финансы и начисления: `/v3/finance/transaction/list` (комиссия, логистика, эквайринг, возвраты, услуги).
  * Реклама: Ozon Performance API (асинхронная генерация отчётов по кампаниям).
* **Wildberries API:**
  * Детализация реализации и финансов: Statistics API `/api/v5/supplier/reportDetailByPeriod` (курсорная пагинация через `rrdid`, содержит продажи, возвраты, комиссию, логистику, штрафы, СПП).
  * Оперативные заказы/остатки: `/api/v1/supplier/orders`, `/api/v1/supplier/sales`, `/api/v1/supplier/stocks`.
  * Реклама: Promotion API `/adv/v1/upd`, `/adv/v2/fullstats`.

**Единые инженерные механизмы адаптеров:**

| Механизм | Реализация |
| :--- | :--- |
| **Нормализация** | Адаптер маппит сырой JSON в типизированные DTO (`NormalizedSale`, `NormalizedExpense`, `NormalizedReturn`), приводит даты к UTC (`ISO-8601`), суммы — к единому знаку и валюте, а внешние коды — к внутреннему `product_id`. Неизвестный SKU отправляется в очередь `unmapped_listings` с алертом, не блокируя остальной пайплайн. |
| **Rate Limits** | Ограничитель запросов на каждый API-ключ и эндпоинт (например, для WB Statistics API — строго соблюдение лимита 1 запрос/мин на `reportDetailByPeriod`), учёт заголовка `Retry-After` при `HTTP 429`. |
| **Retry и DLQ** | Exponential backoff с full jitter (`base * 2^attempt + random`) для `429` и `5xx` (до 5 попыток). При исчерпании попыток задача уходит в Dead-Letter Queue с уведомлением дежурному инженеру. |
| **Идемпотентность** | Трёхуровневая защита: (1) `UNIQUE (marketplace, entity_type, external_id, payload_hash)` в `raw_marketplace_events`, (2) бизнес-ключи `UNIQUE (marketplace, external_order_id, external_line_id)` в `sales` и `UNIQUE (marketplace, external_tx_id)` в `expenses`, (3) `ON CONFLICT DO NOTHING / DO UPDATE` при записи. |

### 4.4. Подключение новых модулей без переработки ядра

Расширяемость обеспечивается тремя архитектурными контрактами:

1. **Доменные события через Transactional Outbox (`outbox_events`).** При изменении данных ядро в той же транзакции пишет событие (`sale.recorded.v1`, `batch.received.v1`, `fifo.recalculated.v1`, `stock.threshold_reached.v1`). Фоновый relay-воркер публикует события в брокер (at-least-once delivery). Новые модули просто подписываются на нужные топики — код ядра при этом не меняется.
2. **Read-Only аналитические витрины (Data Contracts).** Внешние и внутренние потребители (ИИ-агенты, BI, модуль юнит-экономики) читают данные через стабильные SQL View / Materialized View (`mart_daily_unit_economics`, `mart_inventory_valuation`). Изменение внутренней структуры таблиц ядра экранируется слоем витрин.
3. **Сценарии подключения будущих модулей:**
   * **ИИ-ассистент / агенты:** получает read-only доступ к витринам и инструмент безопасного выполнения параметризованных запросов (Text-to-Metrics поверх семантического слоя) + подписку на аномалии маржинальности.
   * **Планирование закупок:** потребляет события `sale.recorded.v1` и `batch.received.v1`, рассчитывает скорость продаж (velocity), lead time поставщика и точку перезаказа (ROP).
   * **Юнит-экономика и автоценообразование:** читает актуальную FIFO-себестоимость следующей партии из `purchase_batches`, тарифы площадок из `expenses` и формирует рекомендованные цены для API Ozon/WB.
   * **Складской WMS:** расширяет сущность `purchase_batches` через привязку `warehouse_id` (FBO Ozon / FBO WB / FBS собственный склад) и подписывается на события отгрузок и возвратов.

---

## 5. Прототип vs Production-архитектура

Реализован самодостаточный веб-прототип для быстрой проверки бизнес-логики, FIFO-математики и UX собственника без поднятия тяжёлой инфраструктуры. Ниже зафиксированы осознанные отличия прототипа от промышленной версии:

| Компонент | Реализация в прототипе | Промышленная версия (Production) |
| :--- | :--- | :--- |
| **СУБД и хранение** | Операции в `localStorage` браузера; `schema.sql` и `reporting_queries.sql` выполняются в SQLite (`sql.js`) прямо в браузере на вкладке «SQL-отчётность» и в автотестах. | **PostgreSQL** как единая БД; партиционирование `sales`, `expenses`, `raw_marketplace_events` по месяцам — когда строк станут миллионы. Отдельное аналитическое хранилище — только если PostgreSQL с витринами перестанет справляться. |
| **Типы данных и деньги** | `NUMERIC` в SQLite + округление `ROUND(..., 2)` и хранение в рублях для наглядности; даты `TEXT` в формате ISO-8601. | Строго `NUMERIC(14, 2)` или `BIGINT` в минорных единицах (копейки) без float-погрешностей; `TIMESTAMPTZ` (UTC) для всех временных меток; `JSONB` с GIN-индексами для `raw_marketplace_events`. |
| **Конкурентность FIFO** | Синхронный детерминированный движок в одном потоке JS/TS. | Пессимистическая сериализация по товару через `pg_advisory_xact_lock(product_id)` + `SELECT ... FOR UPDATE` на активные партии `purchase_batches`. |
| **Аналитика и производительность** | Расчёт в памяти браузера / прямые CTE-запросы в SQLite (десятки мс на тестовом объёме). | Дневная витрина `mart_daily_sku_pnl` (товар × площадка × день), пересобирается инкрементально по событию `fifo.recalculated.v1` только за затронутые дни; отчёт читает витрину, а не сырые таблицы. |
| **Интеграции и асинхронность** | Учебные данные + ручное добавление и удаление операций с мгновенным пересчётом. | Воркеры загрузки по расписанию (cron/systemd timer) + воркер outbox; ключи API — в переменных окружения сервера, не в коде; алерт в Telegram при сбое загрузки или непустой сверке (запрос №4). Очереди и брокер добавляются, когда в них появится реальная нужда. |
| **Безопасность и доступ** | Локальный/демо-доступ без авторизации. | RBAC (собственник, финансист, закупщик, менеджер МП), аудит-лог ручных корректировок, TLS, PITR-бэкапы БД. |