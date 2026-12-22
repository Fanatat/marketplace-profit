// Мост «данные прототипа → SQLite → SQL-отчёт».
// Один и тот же код работает в браузере (вкладка «SQL-отчётность») и в автотестах:
// схема sql/schema.sql создаётся в памяти, туда кладутся поступления, продажи,
// расходы и FIFO-списания, затем выполняются запросы из sql/reporting_queries.sql.
import type { Database, SqlJsStatic } from 'sql.js';
import { calculateAnalytics } from './fifoEngine';
import type { Marketplace, MarketplaceFilter, PurchaseBatch, SaleRecord } from './types';

export type SqlRow = Record<string, string | number | null>;

export interface SqlReportParams {
  dateFrom: string;
  dateTo: string;
  marketplace: MarketplaceFilter;
}

export interface SqlReportResult {
  pnl: SqlRow[];
  inventory: SqlRow[];
  reconciliation: SqlRow[];
  totals: {
    revenue: number;
    cogs: number;
    expenses: number;
    profit: number;
    inventoryQty: number;
    inventoryValue: number;
  };
}

const MP_CODE: Record<Marketplace, string> = { Ozon: 'ozon', WB: 'wb' };

/** Делит файл с запросами на отдельные SELECT/WITH-запросы (комментарии отбрасываются). */
export function splitQueries(sqlText: string): string[] {
  return sqlText
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .filter((line) => !line.trim().startsWith('--'))
    .join('\n')
    .split(';')
    .map((stmt) => stmt.trim())
    .filter((stmt) => /^(WITH|SELECT)\b/i.test(stmt));
}

/** Создаёт базу по schema.sql и загружает в неё операции прототипа. */
export function buildDatabase(
  SQL: SqlJsStatic,
  schemaSql: string,
  purchases: PurchaseBatch[],
  sales: SaleRecord[]
): Database {
  const db = new SQL.Database();
  db.exec(schemaSql);

  // FIFO-списания по всей истории: их считает движок, база их хранит (как в production)
  const full = calculateAnalytics(purchases, sales, {
    dateFrom: '0000-01-01',
    dateTo: '9999-12-31',
    marketplace: 'ALL',
  });

  const productIds = new Map<string, number>();
  const productOf = (id: string, name: string): number => {
    let num = productIds.get(id);
    if (num === undefined) {
      num = productIds.size + 1;
      productIds.set(id, num);
      db.run('INSERT INTO products (id, sku, name) VALUES (?, ?, ?)', [num, id, name]);
    }
    return num;
  };

  const allocatedByBatch = new Map<string, number>();
  for (const s of full.allCalculatedSalesToDate) {
    for (const a of s.allocations) {
      allocatedByBatch.set(a.batchId, (allocatedByBatch.get(a.batchId) ?? 0) + a.quantity);
    }
  }

  const batchIds = new Map<string, number>();
  purchases.forEach((p, idx) => {
    const id = idx + 1;
    batchIds.set(p.id, id);
    const remaining = p.quantity - (allocatedByBatch.get(p.id) ?? 0);
    db.run(
      `INSERT INTO purchase_batches
         (id, product_id, batch_code, received_at, quantity_initial, quantity_remaining, unit_cost, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        productOf(p.productId, p.productName),
        p.id,
        p.date,
        p.quantity,
        remaining,
        p.unitCost,
        remaining > 0 ? 'active' : 'exhausted',
      ]
    );
  });

  const saleIds = new Map<string, number>();
  sales.forEach((s, idx) => {
    const id = idx + 1;
    saleIds.set(s.id, id);
    const mp = MP_CODE[s.marketplace];
    db.run(
      `INSERT INTO sales
         (id, marketplace, external_order_id, product_id, sold_at, quantity, unit_price, gross_amount)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [id, mp, s.id, productOf(s.productId, s.productName), s.date, s.quantity, s.unitPrice, s.quantity * s.unitPrice]
    );
    const expenses: Array<[string, number]> = [
      ['commission', s.commission],
      ['logistics', s.logistics],
      ['advertising', s.ads],
    ];
    for (const [type, amount] of expenses) {
      if (!amount) continue;
      db.run(
        `INSERT INTO expenses
           (marketplace, sale_id, product_id, expense_type, amount, incurred_at, external_tx_id)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [mp, id, productIds.get(s.productId) ?? null, type, amount, s.date, `${s.id}:${type}`]
      );
    }
  });

  for (const s of full.allCalculatedSalesToDate) {
    for (const a of s.allocations) {
      db.run(
        `INSERT INTO sale_batch_allocations (sale_id, batch_id, quantity_allocated, unit_cost, total_cost)
         VALUES (?, ?, ?, ?, ?)`,
        [saleIds.get(s.id) ?? null, batchIds.get(a.batchId) ?? null, a.quantity, a.unitCost, a.totalCost]
      );
    }
  }

  return db;
}

function runQuery(db: Database, sql: string, params: Record<string, string | null>): SqlRow[] {
  const stmt = db.prepare(sql);
  const bind: Record<string, string | null> = {};
  for (const [key, value] of Object.entries(params)) {
    if (sql.includes(key)) bind[key] = value;
  }
  if (Object.keys(bind).length > 0) stmt.bind(bind);
  const rows: SqlRow[] = [];
  while (stmt.step()) rows.push(stmt.getAsObject() as SqlRow);
  stmt.free();
  return rows;
}

const num = (v: unknown): number => (typeof v === 'number' ? v : Number(v ?? 0));
const money = (v: number): number => Math.round(v * 100) / 100;

/** Выполняет запросы 1 (P&L), 2 (остатки) и 4 (сверка) из reporting_queries.sql. */
export function runSqlReport(
  SQL: SqlJsStatic,
  schemaSql: string,
  reportingSql: string,
  purchases: PurchaseBatch[],
  sales: SaleRecord[],
  params: SqlReportParams
): SqlReportResult {
  const queries = splitQueries(reportingSql);
  if (queries.length < 4) {
    throw new Error(`В reporting_queries.sql ожидалось 4 запроса, найдено ${queries.length}`);
  }
  const db = buildDatabase(SQL, schemaSql, purchases, sales);
  try {
    const bind = {
      ':date_from': params.dateFrom || '0000-01-01',
      ':date_to': params.dateTo || '9999-12-31',
      ':as_of_date': params.dateTo || '9999-12-31',
      ':marketplace': params.marketplace === 'ALL' ? null : MP_CODE[params.marketplace],
    };
    const pnl = runQuery(db, queries[0], bind);
    const inventory = runQuery(db, queries[1], bind);
    const reconciliation = runQuery(db, queries[3], bind);
    return {
      pnl,
      inventory,
      reconciliation,
      totals: {
        revenue: money(pnl.reduce((s, r) => s + num(r.revenue), 0)),
        cogs: money(pnl.reduce((s, r) => s + num(r.cogs_fifo), 0)),
        expenses: money(pnl.reduce((s, r) => s + num(r.total_expenses), 0)),
        profit: money(pnl.reduce((s, r) => s + num(r.profit), 0)),
        inventoryQty: inventory.reduce((s, r) => s + num(r.quantity_on_hand), 0),
        inventoryValue: money(inventory.reduce((s, r) => s + num(r.inventory_value_fifo), 0)),
      },
    };
  } finally {
    db.close();
  }
}
