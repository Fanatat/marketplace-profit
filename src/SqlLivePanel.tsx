import React, { useEffect, useState } from 'react';
import initSqlJs, { type SqlJsStatic } from 'sql.js';
import wasmUrl from 'sql.js/dist/sql-wasm.wasm?url';
import { AlertTriangle, Check, Database } from 'lucide-react';
import reportingSql from '../sql/reporting_queries.sql?raw';
import schemaSql from '../sql/schema.sql?raw';
import { formatCurrency, formatPercent } from './engine/fifoEngine';
import { runSqlReport, type SqlReportResult } from './engine/sqlReport';
import type { AnalyticsFilters, PurchaseBatch, SaleRecord, SummaryKpis } from './engine/types';

let sqlPromise: Promise<SqlJsStatic> | null = null;
function loadSql(): Promise<SqlJsStatic> {
  sqlPromise ??= initSqlJs({ locateFile: () => wasmUrl });
  return sqlPromise;
}

interface Props {
  purchases: PurchaseBatch[];
  sales: SaleRecord[];
  filters: AnalyticsFilters;
  kpis: SummaryKpis;
}

const ISSUE_TEXT: Record<string, string> = {
  sale_not_fully_allocated: 'Продажа списана со склада не полностью — продали больше, чем поступило',
  batch_over_allocated: 'Из партии списано больше, чем в неё поступило',
  allocation_cost_mismatch: 'Сумма списания не равна количество × цена партии',
};

/**
 * Запросы из sql/reporting_queries.sql выполняются прямо в браузере (SQLite, sql.js)
 * на текущих данных и фильтрах, а итог сверяется с расчётом на экране.
 */
export function SqlLivePanel({ purchases, sales, filters, kpis }: Props): React.ReactElement {
  const [result, setResult] = useState<SqlReportResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ms, setMs] = useState<number>(0);

  useEffect(() => {
    let cancelled = false;
    loadSql()
      .then((SQL) => {
        const t0 = performance.now();
        const r = runSqlReport(SQL, schemaSql, reportingSql, purchases, sales, filters);
        if (!cancelled) {
          setResult(r);
          setMs(Math.round(performance.now() - t0));
          setError(null);
        }
      })
      .catch((e: unknown) => {
        if (!cancelled) setError(e instanceof Error ? e.message : String(e));
      });
    return () => {
      cancelled = true;
    };
  }, [purchases, sales, filters]);

  if (error) {
    return (
      <div className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800">
        SQL-отчёт не выполнился: {error}
      </div>
    );
  }
  if (!result) {
    return (
      <div className="rounded-xl border border-slate-200 bg-white p-4 text-sm text-slate-500">
        Загружаю SQLite в браузере…
      </div>
    );
  }

  const checks: Array<[string, number, number]> = [
    ['Выручка', result.totals.revenue, kpis.revenue],
    ['Себестоимость FIFO', result.totals.cogs, kpis.cogs],
    ['Расходы площадок', result.totals.expenses, kpis.totalExpenses],
    ['Прибыль', result.totals.profit, kpis.netProfit],
    ['Склад, ₽', result.totals.inventoryValue, kpis.inventoryValue],
  ];
  const allMatch = checks.every(([, a, b]) => Math.abs(a - b) < 0.005);

  return (
    <div className="space-y-3 rounded-xl border border-slate-200 bg-white p-4">
      <div className="flex flex-wrap items-center gap-2">
        <Database className="h-4 w-4 text-slate-500" />
        <h4 className="text-sm font-semibold text-slate-900">
          Запрос №1 выполнен на текущих данных (SQLite в браузере, {ms} мс)
        </h4>
        <span
          className={`ml-auto inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium ${
            allMatch ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-700'
          }`}
        >
          {allMatch ? <Check className="h-3.5 w-3.5" /> : <AlertTriangle className="h-3.5 w-3.5" />}
          {allMatch ? 'SQL сходится с расчётом на экране' : 'SQL и расчёт расходятся'}
        </span>
      </div>

      <div className="grid grid-cols-2 gap-2 text-xs sm:grid-cols-5">
        {checks.map(([label, sqlValue, engineValue]) => (
          <div key={label} className="rounded-lg bg-slate-50 p-2">
            <div className="text-slate-500">{label}</div>
            <div className="font-semibold text-slate-900">{formatCurrency(sqlValue)}</div>
            {Math.abs(sqlValue - engineValue) >= 0.005 && (
              <div className="text-rose-600">на экране {formatCurrency(engineValue)}</div>
            )}
          </div>
        ))}
      </div>

      <div className="overflow-x-auto">
        <table className="min-w-full text-xs">
          <thead className="text-left text-slate-500">
            <tr>
              <th className="py-1 pr-3">Товар</th>
              <th className="py-1 pr-3">Площадка</th>
              <th className="py-1 pr-3 text-right">Шт.</th>
              <th className="py-1 pr-3 text-right">Выручка</th>
              <th className="py-1 pr-3 text-right">FIFO</th>
              <th className="py-1 pr-3 text-right">Комиссия</th>
              <th className="py-1 pr-3 text-right">Логистика</th>
              <th className="py-1 pr-3 text-right">Реклама</th>
              <th className="py-1 pr-3 text-right">Прибыль</th>
              <th className="py-1 text-right">Маржа</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {result.pnl.map((r) => (
              <tr key={`${r.product_id}-${r.marketplace}`}>
                <td className="py-1 pr-3">{r.product_name}</td>
                <td className="py-1 pr-3">{r.marketplace === 'wb' ? 'WB' : 'Ozon'}</td>
                <td className="py-1 pr-3 text-right">{r.units_sold}</td>
                <td className="py-1 pr-3 text-right">{formatCurrency(Number(r.revenue))}</td>
                <td className="py-1 pr-3 text-right">{formatCurrency(Number(r.cogs_fifo))}</td>
                <td className="py-1 pr-3 text-right">{formatCurrency(Number(r.commission_expense))}</td>
                <td className="py-1 pr-3 text-right">{formatCurrency(Number(r.logistics_expense))}</td>
                <td className="py-1 pr-3 text-right">{formatCurrency(Number(r.advertising_expense))}</td>
                <td className="py-1 pr-3 text-right font-semibold">{formatCurrency(Number(r.profit))}</td>
                <td className="py-1 text-right">
                  {r.margin_pct === null ? '—' : formatPercent(Number(r.margin_pct))}
                </td>
              </tr>
            ))}
            {result.pnl.length === 0 && (
              <tr>
                <td colSpan={10} className="py-2 text-slate-500">
                  За выбранный период продаж нет
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <div
        className={`rounded-lg p-3 text-xs ${
          result.reconciliation.length === 0
            ? 'bg-emerald-50 text-emerald-800'
            : 'bg-amber-50 text-amber-900'
        }`}
      >
        <p className="font-semibold">
          Запрос №4 — сверка данных:{' '}
          {result.reconciliation.length === 0
            ? 'нарушений нет, цифрам можно доверять'
            : `найдено нарушений: ${result.reconciliation.length}`}
        </p>
        {result.reconciliation.map((r) => (
          <p key={`${r.issue}-${r.entity_id}`} className="mt-1">
            {ISSUE_TEXT[String(r.issue)] ?? r.issue}: {r.reference} (ожидалось {r.expected_qty}, фактически{' '}
            {r.actual_qty})
          </p>
        ))}
      </div>
    </div>
  );
}
