-- =============================================================================
-- Схема базы данных учёта прибыли на маркетплейсах
-- Целевой диалект: SQLite 3 (совместимо с sql.js для прямого прогона автотестов)
-- Примечание по production (PostgreSQL): см. ARCHITECTURE.md (раздел 5)
-- =============================================================================

PRAGMA foreign_keys = ON;

-- -----------------------------------------------------------------------------
-- 1. Единый канонический каталог товаров
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS products (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    sku         TEXT    NOT NULL UNIQUE,             -- Внутренний канонический артикул (например, 'SKU-A')
    name        TEXT    NOT NULL,                    -- Наименование товара
    category    TEXT,                                -- Товарная категория
    brand       TEXT,                                -- Бренд
    barcode     TEXT,                                -- Базовый штрихкод (EAN-13 / Code128)
    unit        TEXT    NOT NULL DEFAULT 'pcs',      -- Единица измерения
    is_active   INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
    created_at  TEXT    NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at  TEXT    NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- -----------------------------------------------------------------------------
-- 2. Маппинг внешних идентификаторов одного товара на Ozon и Wildberries
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS marketplace_listings (
    id                  INTEGER PRIMARY KEY AUTOINCREMENT,
    product_id          INTEGER NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
    marketplace         TEXT    NOT NULL CHECK (marketplace IN ('ozon', 'wb')),
    external_product_id TEXT    NOT NULL,            -- Ozon: product_id, WB: nmId
    external_sku        TEXT,                        -- Ozon: FBO/FBS SKU, WB: chrtId
    offer_id            TEXT    NOT NULL,            -- Артикул продавца на площадке
    barcode             TEXT,                        -- Баркод карточки на площадке
    is_active           INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
    created_at          TEXT    NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at          TEXT    NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (marketplace, external_product_id),
    UNIQUE (marketplace, offer_id)
);

-- -----------------------------------------------------------------------------
-- 3. Сырой лог событий API маркетплейсов (Staging / Audit Trail)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS raw_marketplace_events (
    id                INTEGER PRIMARY KEY AUTOINCREMENT,
    marketplace       TEXT    NOT NULL CHECK (marketplace IN ('ozon', 'wb')),
    entity_type       TEXT    NOT NULL CHECK (entity_type IN (
                          'order', 'realization', 'finance_tx', 'return', 'ad_spend', 'stock'
                      )),
    external_id       TEXT    NOT NULL,              -- Внешний ID записи у площадки
    event_time        TEXT,                          -- Время события по данным площадки (ISO-8601)
    payload_json      TEXT    NOT NULL,              -- Неизменяемый сырой JSON ответа API
    payload_hash      TEXT    NOT NULL,              -- SHA-256 хэш канонизированного payload_json
    processing_status TEXT    NOT NULL DEFAULT 'pending' CHECK (processing_status IN (
                          'pending', 'processed', 'failed', 'skipped'
                      )),
    error_message     TEXT,
    received_at       TEXT    NOT NULL DEFAULT CURRENT_TIMESTAMP,
    processed_at      TEXT,
    UNIQUE (marketplace, entity_type, external_id, payload_hash)
);

-- -----------------------------------------------------------------------------
-- 4. Курсоры синхронизации коннекторов Ozon и Wildberries
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS sync_cursors (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    marketplace      TEXT    NOT NULL CHECK (marketplace IN ('ozon', 'wb')),
    entity_type      TEXT    NOT NULL CHECK (entity_type IN (
                         'order', 'realization', 'finance_tx', 'return', 'ad_spend', 'stock'
                     )),
    cursor_value     TEXT,                           -- Токен пагинации / rrd_id / since
    last_synced_from TEXT,                           -- Начало последнего синхронизированного окна
    last_synced_to   TEXT,                           -- Конец последнего синхронизированного окна
    lookback_days    INTEGER NOT NULL DEFAULT 14 CHECK (lookback_days >= 0),
    status           TEXT    NOT NULL DEFAULT 'idle' CHECK (status IN ('idle', 'running', 'failed')),
    records_fetched  INTEGER NOT NULL DEFAULT 0 CHECK (records_fetched >= 0),
    error_message    TEXT,
    updated_at       TEXT    NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (marketplace, entity_type)
);

-- -----------------------------------------------------------------------------
-- 5. Партии поступления товаров (основа для FIFO-списания)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS purchase_batches (
    id                 INTEGER PRIMARY KEY AUTOINCREMENT,
    product_id         INTEGER NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
    batch_code         TEXT    NOT NULL UNIQUE,      -- Читаемый код партии (например, 'PB-20251201-001')
    source_type        TEXT    NOT NULL DEFAULT 'purchase' CHECK (source_type IN (
                           'purchase', 'return_restock', 'adjustment'
                       )),
    received_at        TEXT    NOT NULL,             -- Дата поступления (ISO-8601: YYYY-MM-DD или timestamp)
    supplier_name      TEXT,                         -- Поставщик / источник
    document_ref       TEXT,                         -- Номер накладной / УПД / ГТД
    quantity_initial   INTEGER NOT NULL CHECK (quantity_initial > 0),
    quantity_remaining INTEGER NOT NULL CHECK (
                           quantity_remaining >= 0 AND quantity_remaining <= quantity_initial
                       ),
    unit_cost          NUMERIC NOT NULL CHECK (unit_cost >= 0),
    currency           TEXT    NOT NULL DEFAULT 'RUB',
    status             TEXT    NOT NULL DEFAULT 'active' CHECK (status IN (
                           'active', 'exhausted', 'cancelled'
                       )),
    notes              TEXT,
    created_at         TEXT    NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at         TEXT    NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- -----------------------------------------------------------------------------
-- 6. Продажи на маркетплейсах
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS sales (
    id                INTEGER PRIMARY KEY AUTOINCREMENT,
    marketplace       TEXT    NOT NULL CHECK (marketplace IN ('ozon', 'wb')),
    external_order_id TEXT    NOT NULL,              -- Номер отправления Ozon / srid WB
    external_line_id  TEXT    NOT NULL DEFAULT '1',  -- Позиция внутри заказа (для составных заказов)
    product_id        INTEGER NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
    listing_id        INTEGER REFERENCES marketplace_listings(id) ON DELETE SET NULL,
    sold_at           TEXT    NOT NULL,              -- Дата продажи (ISO-8601)
    quantity          INTEGER NOT NULL CHECK (quantity > 0),
    unit_price        NUMERIC NOT NULL CHECK (unit_price >= 0),
    gross_amount      NUMERIC NOT NULL CHECK (gross_amount >= 0),
    status            TEXT    NOT NULL DEFAULT 'completed' CHECK (status IN (
                          'completed', 'partial_return', 'returned', 'cancelled', 'void'
                      )),
    is_adjustment     INTEGER NOT NULL DEFAULT 0 CHECK (is_adjustment IN (0, 1)),
    parent_sale_id    INTEGER REFERENCES sales(id) ON DELETE RESTRICT,
    raw_event_id      INTEGER REFERENCES raw_marketplace_events(id) ON DELETE SET NULL,
    created_at        TEXT    NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at        TEXT    NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (marketplace, external_order_id, external_line_id)
);

-- -----------------------------------------------------------------------------
-- 7. Аллокации FIFO: связь конкретной продажи с конкретными партиями списания
--    Хранение аллокаций материализует расчёт FIFO, ускоряет отчёты и даёт
--    полную прозрачность аудита себестоимости + версионирование при пересчёте.
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS sale_batch_allocations (
    id                 INTEGER PRIMARY KEY AUTOINCREMENT,
    sale_id            INTEGER NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
    batch_id           INTEGER NOT NULL REFERENCES purchase_batches(id) ON DELETE RESTRICT,
    quantity_allocated INTEGER NOT NULL CHECK (quantity_allocated > 0),
    unit_cost          NUMERIC NOT NULL CHECK (unit_cost >= 0),
    total_cost         NUMERIC NOT NULL CHECK (total_cost >= 0),
    allocation_version INTEGER NOT NULL DEFAULT 1 CHECK (allocation_version > 0),
    is_active          INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
    allocated_at       TEXT    NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- -----------------------------------------------------------------------------
-- 8. Возвраты и отмены товаров
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS returns (
    id                 INTEGER PRIMARY KEY AUTOINCREMENT,
    sale_id            INTEGER NOT NULL REFERENCES sales(id) ON DELETE RESTRICT,
    product_id         INTEGER NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
    marketplace        TEXT    NOT NULL CHECK (marketplace IN ('ozon', 'wb')),
    external_return_id TEXT    NOT NULL,             -- Внешний ID возврата у маркетплейса
    returned_at        TEXT    NOT NULL,             -- Дата возврата (ISO-8601)
    quantity           INTEGER NOT NULL CHECK (quantity > 0),
    refund_amount      NUMERIC NOT NULL CHECK (refund_amount >= 0),
    return_reason      TEXT,                         -- Причина возврата
    condition          TEXT    NOT NULL DEFAULT 'sellable' CHECK (condition IN (
                           'sellable', 'defective', 'damaged_in_transit', 'lost'
                       )),
    restock_batch_id   INTEGER REFERENCES purchase_batches(id) ON DELETE SET NULL,
    status             TEXT    NOT NULL DEFAULT 'processed' CHECK (status IN (
                           'pending', 'processed', 'disputed', 'cancelled'
                       )),
    raw_event_id       INTEGER REFERENCES raw_marketplace_events(id) ON DELETE SET NULL,
    created_at         TEXT    NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (marketplace, external_return_id)
);

-- -----------------------------------------------------------------------------
-- 9. Финансовые расходы и проводки маркетплейсов (иммутабельный леджер)
--    amount всегда >= 0; направление задаётся direction ('debit' = расход,
--    'credit' = сторно / компенсация при корректировке задним числом).
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS expenses (
    id                INTEGER PRIMARY KEY AUTOINCREMENT,
    marketplace       TEXT    NOT NULL CHECK (marketplace IN ('ozon', 'wb')),
    sale_id           INTEGER REFERENCES sales(id) ON DELETE SET NULL,
    product_id        INTEGER REFERENCES products(id) ON DELETE RESTRICT,
    expense_type      TEXT    NOT NULL CHECK (expense_type IN (
                          'commission', 'logistics', 'advertising', 'storage',
                          'penalty', 'acquiring', 'return_logistics', 'other'
                      )),
    direction         TEXT    NOT NULL DEFAULT 'debit' CHECK (direction IN ('debit', 'credit')),
    amount            NUMERIC NOT NULL CHECK (amount >= 0),
    incurred_at       TEXT    NOT NULL,              -- Дата начисления расхода (ISO-8601)
    external_tx_id    TEXT,                          -- Внешний ID финансовой транзакции
    allocation_method TEXT    NOT NULL DEFAULT 'direct' CHECK (allocation_method IN (
                          'direct', 'revenue_share', 'unit_share', 'manual'
                      )),
    description       TEXT,
    is_adjustment     INTEGER NOT NULL DEFAULT 0 CHECK (is_adjustment IN (0, 1)),
    parent_expense_id INTEGER REFERENCES expenses(id) ON DELETE RESTRICT,
    raw_event_id      INTEGER REFERENCES raw_marketplace_events(id) ON DELETE SET NULL,
    created_at        TEXT    NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (marketplace, external_tx_id)
);

-- -----------------------------------------------------------------------------
-- 10. Transactional Outbox для подключения будущих модулей по доменным событиям
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS outbox_events (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    aggregate_type TEXT    NOT NULL,                 -- 'sale', 'batch', 'return', 'expense', 'fifo_recalc'
    aggregate_id   INTEGER NOT NULL,
    event_type     TEXT    NOT NULL,                 -- Например: 'sale.recorded.v1', 'fifo.recalculated.v1'
    payload_json   TEXT    NOT NULL,
    status         TEXT    NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'published', 'failed')),
    retry_count    INTEGER NOT NULL DEFAULT 0 CHECK (retry_count >= 0),
    created_at     TEXT    NOT NULL DEFAULT CURRENT_TIMESTAMP,
    published_at   TEXT
);

-- =============================================================================
-- Индексы под FIFO-списание, управленческую отчётность и ingestion
-- =============================================================================

-- Быстрый поиск канонического товара по внешним кодам площадок
CREATE INDEX IF NOT EXISTS idx_listings_product
    ON marketplace_listings (product_id, marketplace);

CREATE INDEX IF NOT EXISTS idx_listings_barcode
    ON marketplace_listings (marketplace, barcode);

-- FIFO-выборка незакрытых партий в строгом хронологическом порядке (received_at, id)
CREATE INDEX IF NOT EXISTS idx_batches_fifo_lookup
    ON purchase_batches (product_id, status, received_at ASC, id ASC);

CREATE INDEX IF NOT EXISTS idx_batches_received_at
    ON purchase_batches (received_at, product_id);

-- Фильтрация продаж по периоду, площадке и товару (отчёты P&L и пересчёт FIFO-окна)
CREATE INDEX IF NOT EXISTS idx_sales_period_reporting
    ON sales (sold_at, status, marketplace, product_id);

CREATE INDEX IF NOT EXISTS idx_sales_product_date
    ON sales (product_id, sold_at ASC, id ASC);

-- Уникальность активной аллокации (sale_id, batch_id) и ускорение расчёта COGS/остатков
CREATE UNIQUE INDEX IF NOT EXISTS uq_allocations_active_sale_batch
    ON sale_batch_allocations (sale_id, batch_id)
    WHERE is_active = 1;

CREATE INDEX IF NOT EXISTS idx_allocations_sale_active
    ON sale_batch_allocations (sale_id, is_active);

CREATE INDEX IF NOT EXISTS idx_allocations_batch_active
    ON sale_batch_allocations (batch_id, is_active);

-- Агрегация расходов по продажам и по периоду/товару/площадке
CREATE INDEX IF NOT EXISTS idx_expenses_sale
    ON expenses (sale_id);

CREATE INDEX IF NOT EXISTS idx_expenses_period_reporting
    ON expenses (incurred_at, marketplace, product_id, expense_type);

-- Возвраты по продаже и дате
CREATE INDEX IF NOT EXISTS idx_returns_sale
    ON returns (sale_id);

CREATE INDEX IF NOT EXISTS idx_returns_period
    ON returns (returned_at, marketplace, product_id);

-- Очередь обработки сырых событий и outbox
CREATE INDEX IF NOT EXISTS idx_raw_events_status
    ON raw_marketplace_events (processing_status, received_at);

CREATE INDEX IF NOT EXISTS idx_outbox_pending
    ON outbox_events (status, created_at)
    WHERE status = 'pending';