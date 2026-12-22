-- =============================================================================
-- Управленческие и аудиторские SQL-запросы (SQLite 3 / sql.js)
-- Каждый запрос самодостаточен и использует именованные bind-параметры.
-- =============================================================================


-- =============================================================================
-- ЗАПРОС 1: Управленческий P&L-отчёт по товарам и маркетплейсам за период
-- Параметры:
--   :date_from  TEXT  Начало периода включительно (ISO-8601, напр. '2026-12-01')
--   :date_to    TEXT  Конец периода включительно  (ISO-8601, напр. '2026-12-07')
--   :marketplace TEXT 'ozon' | 'wb' | NULL (NULL = все площадки)
--
-- Архитектурная особенность:
--   Продажи, FIFO-аллокации и расходы агрегируются в независимых CTE до JOIN.
--   Это полностью исключает эффект декартова произведения (fan-out) и задвоение
--   выручки/расходов, когда одна продажа списана из нескольких партий FIFO
--   (например, Продажа 05.12 на Ozon: 2 шт = 1 шт по 800 ₽ + 1 шт по 1 000 ₽).
-- =============================================================================
WITH filtered_sales AS (
    SELECT
        s.id,
        s.product_id,
        s.marketplace,
        s.quantity,
        s.gross_amount
    FROM sales s
    WHERE s.status NOT IN ('cancelled', 'void')
      AND s.sold_at >= :date_from
      AND s.sold_at < date(:date_to, '+1 day')
      AND (:marketplace IS NULL OR s.marketplace = :marketplace)
),
sales_agg AS (
    SELECT
        fs.product_id,
        fs.marketplace,
        SUM(fs.quantity)               AS units_sold,
        ROUND(SUM(fs.gross_amount), 2) AS revenue
    FROM filtered_sales fs
    GROUP BY fs.product_id, fs.marketplace
),
cogs_agg AS (
    SELECT
        fs.product_id,
        fs.marketplace,
        ROUND(SUM(sba.total_cost), 2) AS cogs_fifo
    FROM filtered_sales fs
    INNER JOIN sale_batch_allocations sba
        ON sba.sale_id = fs.id
       AND sba.is_active = 1
    GROUP BY fs.product_id, fs.marketplace
),
signed_expenses AS (
    SELECT
        COALESCE(e.product_id, fs.product_id) AS product_id,
        e.marketplace,
        e.expense_type,
        CASE
            WHEN e.direction = 'credit' THEN -e.amount
            ELSE e.amount
        END AS net_amount
    FROM expenses e
    LEFT JOIN filtered_sales fs
        ON fs.id = e.sale_id
    WHERE (
        -- Расходы, напрямую привязанные к продажам выбранного периода
        fs.id IS NOT NULL
        -- Либо не привязанные к конкретной продаже расходы периода (реклама, хранение, штрафы)
        OR (
            e.sale_id IS NULL
            AND e.incurred_at >= :date_from
            AND e.incurred_at < date(:date_to, '+1 day')
            AND (:marketplace IS NULL OR e.marketplace = :marketplace)
        )
    )
),
expenses_agg AS (
    SELECT
        se.product_id,
        se.marketplace,
        ROUND(SUM(CASE WHEN se.expense_type = 'commission'  THEN se.net_amount ELSE 0 END), 2) AS commission_expense,
        ROUND(SUM(CASE WHEN se.expense_type = 'logistics'   THEN se.net_amount ELSE 0 END), 2) AS logistics_expense,
        ROUND(SUM(CASE WHEN se.expense_type = 'advertising' THEN se.net_amount ELSE 0 END), 2) AS advertising_expense,
        ROUND(SUM(CASE WHEN se.expense_type NOT IN ('commission', 'logistics', 'advertising')
                       THEN se.net_amount ELSE 0 END), 2)                                      AS other_expenses,
        ROUND(SUM(se.net_amount), 2)                                                           AS total_expenses
    FROM signed_expenses se
    WHERE se.product_id IS NOT NULL
    GROUP BY se.product_id, se.marketplace
),
report_keys AS (
    SELECT product_id, marketplace FROM sales_agg
    UNION
    SELECT product_id, marketplace FROM expenses_agg
)
SELECT
    p.id                                                            AS product_id,
    p.sku                                                           AS sku,
    p.name                                                          AS product_name,
    rk.marketplace                                                  AS marketplace,
    COALESCE(sa.units_sold, 0)                                      AS units_sold,
    ROUND(COALESCE(sa.revenue, 0.0), 2)                             AS revenue,
    ROUND(COALESCE(ca.cogs_fifo, 0.0), 2)                           AS cogs_fifo,
    ROUND(COALESCE(ea.commission_expense, 0.0), 2)                  AS commission_expense,
    ROUND(COALESCE(ea.logistics_expense, 0.0), 2)                   AS logistics_expense,
    ROUND(COALESCE(ea.advertising_expense, 0.0), 2)                 AS advertising_expense,
    ROUND(COALESCE(ea.other_expenses, 0.0), 2)                      AS other_expenses,
    ROUND(COALESCE(ea.total_expenses, 0.0), 2)                      AS total_expenses,
    ROUND(
        COALESCE(sa.revenue, 0.0)
        - COALESCE(ca.cogs_fifo, 0.0)
        - COALESCE(ea.total_expenses, 0.0),
        2
    )                                                               AS profit,
    ROUND(
        (
            COALESCE(sa.revenue, 0.0)
            - COALESCE(ca.cogs_fifo, 0.0)
            - COALESCE(ea.total_expenses, 0.0)
        ) * 100.0 / NULLIF(COALESCE(sa.revenue, 0.0), 0.0),
        2
    )                                                               AS margin_pct
FROM report_keys rk
INNER JOIN products p
    ON p.id = rk.product_id
LEFT JOIN sales_agg sa
    ON sa.product_id = rk.product_id
   AND sa.marketplace = rk.marketplace
LEFT JOIN cogs_agg ca
    ON ca.product_id = rk.product_id
   AND ca.marketplace = rk.marketplace
LEFT JOIN expenses_agg ea
    ON ea.product_id = rk.product_id
   AND ea.marketplace = rk.marketplace
ORDER BY profit DESC, p.sku ASC, rk.marketplace ASC;


-- =============================================================================
-- ЗАПРОС 2: Остатки товаров на складе и их стоимость по незакрытым партиям FIFO
--           на произвольную дату среза (Point-in-Time Inventory Valuation)
-- Параметры:
--   :as_of_date  TEXT  Дата среза включительно (ISO-8601, напр. '2026-12-07')
--
-- Архитектурная особенность:
--   Остаток рассчитывается не из мутируемого поля quantity_remaining (которое
--   отражает только «сейчас»), а реконструкцией на дату :as_of_date:
--   поступившие до даты партии минус активные списания по продажам до этой даты.
-- =============================================================================
WITH allocated_as_of AS (
    SELECT
        sba.batch_id,
        SUM(sba.quantity_allocated) AS qty_allocated
    FROM sale_batch_allocations sba
    INNER JOIN sales s
        ON s.id = sba.sale_id
    WHERE sba.is_active = 1
      AND s.status NOT IN ('cancelled', 'void')
      AND s.sold_at < date(:as_of_date, '+1 day')
    GROUP BY sba.batch_id
),
open_batches AS (
    SELECT
        pb.id                                                   AS batch_id,
        pb.product_id                                           AS product_id,
        pb.batch_code                                           AS batch_code,
        pb.received_at                                          AS received_at,
        pb.unit_cost                                            AS unit_cost,
        pb.quantity_initial - COALESCE(a.qty_allocated, 0)      AS qty_on_hand,
        ROUND(
            (pb.quantity_initial - COALESCE(a.qty_allocated, 0)) * pb.unit_cost,
            2
        )                                                       AS batch_stock_value
    FROM purchase_batches pb
    LEFT JOIN allocated_as_of a
        ON a.batch_id = pb.id
    WHERE pb.status != 'cancelled'
      AND pb.received_at < date(:as_of_date, '+1 day')
      AND (pb.quantity_initial - COALESCE(a.qty_allocated, 0)) > 0
)
SELECT
    p.id                                                            AS product_id,
    p.sku                                                           AS sku,
    p.name                                                          AS product_name,
    COUNT(ob.batch_id)                                              AS open_batches_count,
    SUM(ob.qty_on_hand)                                             AS quantity_on_hand,
    ROUND(SUM(ob.batch_stock_value), 2)                             AS inventory_value_fifo,
    ROUND(
        SUM(ob.batch_stock_value) * 1.0 / NULLIF(SUM(ob.qty_on_hand), 0),
        2
    )                                                               AS avg_fifo_unit_cost,
    MIN(ob.received_at)                                             AS oldest_open_batch_date
FROM open_batches ob
INNER JOIN products p
    ON p.id = ob.product_id
GROUP BY p.id, p.sku, p.name
ORDER BY inventory_value_fifo DESC, p.sku ASC;


-- =============================================================================
-- ЗАПРОС 3: Детализация списания конкретной продажи по партиям закупки (FIFO Audit)
-- Параметры:
--   :sale_id  INTEGER  Внутренний идентификатор продажи (sales.id)
--
-- Назначение:
--   Обеспечивает drill-down для собственника и финансиста: показывает, из каких
--   именно закупочных партий, в каком количестве и по какой цене сформировалась
--   себестоимость выбранной продажи.
-- =============================================================================
SELECT
    s.id                                                        AS sale_id,
    s.external_order_id                                         AS external_order_id,
    s.sold_at                                                   AS sold_at,
    s.marketplace                                               AS marketplace,
    p.sku                                                       AS sku,
    p.name                                                      AS product_name,
    s.quantity                                                  AS sale_quantity,
    ROUND(s.unit_price, 2)                                      AS sale_unit_price,
    ROUND(s.gross_amount, 2)                                    AS sale_revenue,
    sba.id                                                      AS allocation_id,
    sba.allocation_version                                      AS allocation_version,
    pb.id                                                       AS batch_id,
    pb.batch_code                                               AS batch_code,
    pb.received_at                                              AS batch_received_at,
    pb.supplier_name                                            AS supplier_name,
    sba.quantity_allocated                                      AS quantity_allocated,
    ROUND(sba.unit_cost, 2)                                     AS batch_unit_cost,
    ROUND(sba.total_cost, 2)                                    AS allocated_cost,
    ROUND(
        SUM(sba.total_cost) OVER (PARTITION BY s.id),
        2
    )                                                           AS sale_total_cogs_fifo,
    ROUND(
        sba.total_cost * 100.0 / NULLIF(SUM(sba.total_cost) OVER (PARTITION BY s.id), 0.0),
        2
    )                                                           AS cost_share_pct
FROM sales s
INNER JOIN products p
    ON p.id = s.product_id
INNER JOIN sale_batch_allocations sba
    ON sba.sale_id = s.id
   AND sba.is_active = 1
INNER JOIN purchase_batches pb
    ON pb.id = sba.batch_id
WHERE s.id = :sale_id
ORDER BY pb.received_at ASC, pb.id ASC;


-- =============================================================================
-- ЗАПРОС 4 (Сверка): операции, из-за которых показатели нельзя считать верными
-- Параметры: нет
--
-- Назначение:
--   Запускается после каждой загрузки и после каждого обновления системы.
--   Пустой результат = данные согласованы. Любая строка = отчёт помечается
--   «требует проверки», а не показывается как достоверный.
--   1) продажа списана по FIFO не полностью (продали больше, чем было на складе);
--   2) из партии списано больше, чем в неё поступило;
--   3) сумма списания не равна количество × цена партии.
-- =============================================================================
SELECT
    'sale_not_fully_allocated'                                  AS issue,
    s.id                                                        AS entity_id,
    s.external_order_id                                         AS reference,
    s.quantity                                                  AS expected_qty,
    COALESCE(SUM(sba.quantity_allocated), 0)                    AS actual_qty
FROM sales s
LEFT JOIN sale_batch_allocations sba
    ON sba.sale_id = s.id
   AND sba.is_active = 1
WHERE s.status NOT IN ('cancelled', 'void')
GROUP BY s.id, s.external_order_id, s.quantity
HAVING COALESCE(SUM(sba.quantity_allocated), 0) <> s.quantity

UNION ALL

SELECT
    'batch_over_allocated'                                      AS issue,
    pb.id                                                       AS entity_id,
    pb.batch_code                                               AS reference,
    pb.quantity_initial                                         AS expected_qty,
    SUM(sba.quantity_allocated)                                 AS actual_qty
FROM purchase_batches pb
INNER JOIN sale_batch_allocations sba
    ON sba.batch_id = pb.id
   AND sba.is_active = 1
GROUP BY pb.id, pb.batch_code, pb.quantity_initial
HAVING SUM(sba.quantity_allocated) > pb.quantity_initial

UNION ALL

SELECT
    'allocation_cost_mismatch'                                  AS issue,
    sba.id                                                      AS entity_id,
    pb.batch_code                                               AS reference,
    ROUND(sba.quantity_allocated * pb.unit_cost, 2)             AS expected_qty,
    ROUND(sba.total_cost, 2)                                    AS actual_qty
FROM sale_batch_allocations sba
INNER JOIN purchase_batches pb
    ON pb.id = sba.batch_id
WHERE sba.is_active = 1
  AND ABS(sba.quantity_allocated * pb.unit_cost - sba.total_cost) > 0.005;
