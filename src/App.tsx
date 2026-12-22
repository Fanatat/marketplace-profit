import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  BarChart3,
  Boxes,
  Calendar,
  Check,
  ChevronRight,
  ClipboardList,
  Copy,
  Trash2,
  Database,
  Info,
  Layers,
  Package,
  Plus,
  Receipt,
  RotateCcw,
  TrendingUp,
  Wallet,
  X,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import reportingSql from '../sql/reporting_queries.sql?raw';
import schemaSql from '../sql/schema.sql?raw';
import { SqlLivePanel } from './SqlLivePanel';
import { buildInsights } from './engine/insights';
import {
  calculateAnalytics,
  formatCurrency,
  formatDateRu,
  formatPercent,
  getAvailableStockByProduct,
  roundMoney,
} from './engine/fifoEngine';
import {
  DEFAULT_FILTERS,
  INITIAL_PRODUCTS,
  INITIAL_PURCHASES,
  INITIAL_SALES,
  MARKETPLACE_META,
} from './engine/seedData';
import type {
  AnalyticsFilters,
  CalculatedSale,
  Marketplace,
  MarketplaceFilter,
  PurchaseBatch,
  SaleRecord,
} from './engine/types';

type ActiveTab = 'overview' | 'inventory' | 'journal' | 'sql';
type ChartGrouping = 'product' | 'marketplace';
type KpiDrawerKey = 'profit' | 'revenue' | 'cogs' | 'expenses' | 'inventory';
type SqlViewMode = 'reporting' | 'schema';

const STORAGE_PURCHASES_KEY = 'marketplace_profit_purchases_v1';
const STORAGE_SALES_KEY = 'marketplace_profit_sales_v1';

function loadFromStorage<T>(key: string, fallback: T): T {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return fallback;
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as T) : fallback;
  } catch {
    return fallback;
  }
}

function formatTooltipCurrency(
  value: number | string | ReadonlyArray<number | string> | undefined
): string {
  const numeric = typeof value === 'number' ? value : Number(value ?? 0);
  return Number.isFinite(numeric) ? formatCurrency(numeric) : '0 ₽';
}

export default function App(): React.ReactElement {
  const [purchases, setPurchases] = useState<PurchaseBatch[]>(() =>
    loadFromStorage(STORAGE_PURCHASES_KEY, INITIAL_PURCHASES)
  );
  const [sales, setSales] = useState<SaleRecord[]>(() =>
    loadFromStorage(STORAGE_SALES_KEY, INITIAL_SALES)
  );
  // Период по умолчанию — от первой до последней сохранённой операции,
  // чтобы добавленные операции не «пропадали» после перезагрузки страницы
  const [filters, setFilters] = useState<AnalyticsFilters>(() => {
    const dates = [...purchases, ...sales].map((op) => op.date).sort();
    if (dates.length === 0) return DEFAULT_FILTERS;
    return {
      ...DEFAULT_FILTERS,
      dateFrom: dates[0] < DEFAULT_FILTERS.dateFrom ? dates[0] : DEFAULT_FILTERS.dateFrom,
      dateTo: dates[dates.length - 1] > DEFAULT_FILTERS.dateTo ? dates[dates.length - 1] : DEFAULT_FILTERS.dateTo,
    };
  });
  const [activeTab, setActiveTab] = useState<ActiveTab>('overview');
  const [chartGrouping, setChartGrouping] = useState<ChartGrouping>('product');
  const [inventoryProductFilter, setInventoryProductFilter] =
    useState<string>('ALL');
  const [journalFilter, setJournalFilter] = useState<
    'all' | 'sales' | 'purchases'
  >('all');
  const [sqlViewMode, setSqlViewMode] = useState<SqlViewMode>('reporting');
  const [copiedSql, setCopiedSql] = useState<boolean>(false);

  // Панели расшифровки и модальные окна
  const [selectedSale, setSelectedSale] = useState<CalculatedSale | null>(null);
  const [activeKpiDrawer, setActiveKpiDrawer] = useState<KpiDrawerKey | null>(
    null
  );
  const [isPurchaseModalOpen, setIsPurchaseModalOpen] =
    useState<boolean>(false);
  const [isSaleModalOpen, setIsSaleModalOpen] = useState<boolean>(false);

  // Сохранение операций в localStorage
  useEffect(() => {
    try {
      window.localStorage.setItem(
        STORAGE_PURCHASES_KEY,
        JSON.stringify(purchases)
      );
    } catch {
      // Игнорируем ограничения квоты хранилища
    }
  }, [purchases]);

  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_SALES_KEY, JSON.stringify(sales));
    } catch {
      // Игнорируем ограничения квоты хранилища
    }
  }, [sales]);

  // Актуальный список товаров из справочника + пользовательских поступлений/продаж
  const products = useMemo(() => {
    const map = new Map<string, { id: string; name: string }>();
    for (const p of INITIAL_PRODUCTS) {
      map.set(p.id, { id: p.id, name: p.name });
    }
    for (const p of purchases) {
      map.set(p.productId, { id: p.productId, name: p.productName });
    }
    for (const s of sales) {
      if (!map.has(s.productId)) {
        map.set(s.productId, { id: s.productId, name: s.productName });
      }
    }
    return Array.from(map.values()).sort((a, b) =>
      a.name.localeCompare(b.name, 'ru')
    );
  }, [purchases, sales]);

  // Границы всех дат в данных для кнопки «Весь период»
  const fullDateRange = useMemo(() => {
    const allDates = [
      ...purchases.map((p) => p.date),
      ...sales.map((s) => s.date),
    ].sort();
    return {
      min: allDates[0] ?? DEFAULT_FILTERS.dateFrom,
      max: allDates[allDates.length - 1] ?? DEFAULT_FILTERS.dateTo,
    };
  }, [purchases, sales]);

  // Основной пересчёт аналитики FIFO
  const analytics = useMemo(
    () => calculateAnalytics(purchases, sales, filters),
    [purchases, sales, filters]
  );

  // Данные для столбчатого графика
  const barChartData = useMemo(() => {
    if (chartGrouping === 'product') {
      return analytics.byProduct.map((row) => ({
        name: row.productName,
        Выручка: row.revenue,
        'Себестоимость FIFO': row.cogs,
        Расходы: row.expenses,
        Прибыль: row.netProfit,
      }));
    }
    return analytics.byMarketplace.map((row) => ({
      name: row.marketplace,
      Выручка: row.revenue,
      'Себестоимость FIFO': row.cogs,
      Расходы: row.expenses,
      Прибыль: row.netProfit,
    }));
  }, [analytics.byProduct, analytics.byMarketplace, chartGrouping]);

  // Фильтрация остатков по выбранному товару
  const visibleInventory = useMemo(() => {
    if (inventoryProductFilter === 'ALL') {
      return analytics.inventoryByProduct;
    }
    return analytics.inventoryByProduct.filter(
      (item) => item.productId === inventoryProductFilter
    );
  }, [analytics.inventoryByProduct, inventoryProductFilter]);

  const handleReset = (): void => {
    setPurchases(INITIAL_PURCHASES);
    setSales(INITIAL_SALES);
    setFilters(DEFAULT_FILTERS);
    setInventoryProductFilter('ALL');
    setSelectedSale(null);
    setActiveKpiDrawer(null);
    try {
      window.localStorage.removeItem(STORAGE_PURCHASES_KEY);
      window.localStorage.removeItem(STORAGE_SALES_KEY);
    } catch {
      // Игнорируем ошибки хранилища
    }
  };

  const handleAddPurchase = (
    payload: Omit<PurchaseBatch, 'id' | 'createdAt'>
  ): void => {
    const nextCreatedAt =
      Math.max(
        0,
        ...purchases.map((p) => p.createdAt),
        ...sales.map((s) => s.createdAt)
      ) + 1;
    const newBatch: PurchaseBatch = {
      ...payload,
      id: `p-${Date.now()}`,
      createdAt: nextCreatedAt,
    };
    setPurchases((prev) => [...prev, newBatch]);
    setFilters((prev) => ({
      ...prev,
      dateFrom: payload.date < prev.dateFrom ? payload.date : prev.dateFrom,
      dateTo: payload.date > prev.dateTo ? payload.date : prev.dateTo,
    }));
    setIsPurchaseModalOpen(false);
  };

  const handleAddSale = (
    payload: Omit<SaleRecord, 'id' | 'createdAt'>
  ): void => {
    const nextCreatedAt =
      Math.max(
        0,
        ...purchases.map((p) => p.createdAt),
        ...sales.map((s) => s.createdAt)
      ) + 1;
    const newSale: SaleRecord = {
      ...payload,
      id: `s-${Date.now()}`,
      createdAt: nextCreatedAt,
    };
    setSales((prev) => [...prev, newSale]);
    setFilters((prev) => ({
      ...prev,
      dateFrom: payload.date < prev.dateFrom ? payload.date : prev.dateFrom,
      dateTo: payload.date > prev.dateTo ? payload.date : prev.dateTo,
      marketplace:
        prev.marketplace !== 'ALL' && prev.marketplace !== payload.marketplace
          ? 'ALL'
          : prev.marketplace,
    }));
    setIsSaleModalOpen(false);
  };

  // Удаление ошибочной операции = правка задним числом: FIFO и все отчёты пересчитываются
  const handleDeleteSale = (sale: SaleRecord): void => {
    if (!window.confirm(`Удалить продажу ${formatDateRu(sale.date)} «${sale.productName}» (${sale.marketplace})? Себестоимость и остатки пересчитаются.`)) return;
    setSales((prev) => prev.filter((s) => s.id !== sale.id));
    setSelectedSale(null);
  };

  const handleDeletePurchase = (batch: PurchaseBatch): void => {
    if (!window.confirm(`Удалить поступление ${formatDateRu(batch.date)} «${batch.productName}» (${batch.quantity} шт.)? FIFO пересчитается для всех продаж после этой даты.`)) return;
    setPurchases((prev) => prev.filter((p) => p.id !== batch.id));
  };

  const handleCopySql = async (): Promise<void> => {
    const text = sqlViewMode === 'reporting' ? reportingSql : schemaSql;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedSql(true);
      window.setTimeout(() => setCopiedSql(false), 2000);
    } catch {
      setCopiedSql(false);
    }
  };

  const { summaryKpis } = analytics;

  const isPresetActive = (from: string, to: string): boolean =>
    filters.dateFrom === from && filters.dateTo === to;

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 antialiased">
      {/* Шапка */}
      <header className="sticky top-0 z-20 border-b border-slate-200 bg-white/95 backdrop-blur">
        <div className="mx-auto max-w-7xl px-4 py-4 sm:px-6 lg:px-8">
          <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-slate-900 text-white shadow-sm">
                <BarChart3 className="h-5 w-5" />
              </div>
              <div>
                <h1 className="text-lg font-semibold tracking-tight text-slate-900">
                  Прибыль маркетплейса • Управленческий учёт
                </h1>
                <p className="text-xs text-slate-500">
                  Партионный учёт себестоимости FIFO, маржинальность и остатки
                  по маркетплейсам
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setIsPurchaseModalOpen(true)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-700 shadow-xs transition hover:bg-slate-50"
              >
                <Plus className="h-4 w-4 text-emerald-600" />
                Поступление
              </button>
              <button
                type="button"
                onClick={() => setIsSaleModalOpen(true)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-2 text-sm font-medium text-white shadow-xs transition hover:bg-slate-800"
              >
                <Plus className="h-4 w-4" />
                Продажа
              </button>
              <button
                type="button"
                onClick={handleReset}
                title="Сбросить к контрольному набору данных"
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm font-medium text-slate-600 transition hover:bg-slate-100 hover:text-slate-900"
              >
                <RotateCcw className="h-4 w-4" />
                Сбросить
              </button>
            </div>
          </div>

          {/* Панель фильтров */}
          <div className="mt-4 flex flex-col gap-3 border-t border-slate-100 pt-3 md:flex-row md:items-center md:justify-between">
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5">
                <Calendar className="h-4 w-4 text-slate-400" />
                <input
                  type="date"
                  aria-label="Дата начала периода"
                  value={filters.dateFrom}
                  onChange={(e) =>
                    setFilters((prev) => ({
                      ...prev,
                      dateFrom: e.target.value,
                    }))
                  }
                  className="bg-transparent text-xs font-medium text-slate-700 outline-none tabular-nums"
                />
                <span className="text-slate-400">—</span>
                <input
                  type="date"
                  aria-label="Дата окончания периода"
                  value={filters.dateTo}
                  onChange={(e) =>
                    setFilters((prev) => ({ ...prev, dateTo: e.target.value }))
                  }
                  className="bg-transparent text-xs font-medium text-slate-700 outline-none tabular-nums"
                />
              </div>

              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() =>
                    setFilters((prev) => ({
                      ...prev,
                      dateFrom: fullDateRange.min,
                      dateTo: fullDateRange.max,
                    }))
                  }
                  className={`rounded-md px-2.5 py-1.5 text-xs font-medium transition ${
                    isPresetActive(fullDateRange.min, fullDateRange.max)
                      ? 'bg-slate-900 text-white'
                      : 'border border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                  }`}
                >
                  Весь период
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setFilters((prev) => ({
                      ...prev,
                      dateFrom: '2026-12-05',
                      dateTo: '2026-12-06',
                    }))
                  }
                  className={`rounded-md px-2.5 py-1.5 text-xs font-medium transition ${
                    isPresetActive('2026-12-05', '2026-12-06')
                      ? 'bg-slate-900 text-white'
                      : 'border border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                  }`}
                >
                  05–06.12
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setFilters((prev) => ({
                      ...prev,
                      dateFrom: '2026-12-07',
                      dateTo: '2026-12-07',
                    }))
                  }
                  className={`rounded-md px-2.5 py-1.5 text-xs font-medium transition ${
                    isPresetActive('2026-12-07', '2026-12-07')
                      ? 'bg-slate-900 text-white'
                      : 'border border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                  }`}
                >
                  07.12
                </button>
              </div>
            </div>

            {/* Фильтр площадки */}
            <div className="inline-flex items-center rounded-lg border border-slate-200 bg-slate-100 p-0.5">
              {(['ALL', 'Ozon', 'WB'] as MarketplaceFilter[]).map((mp) => {
                const active = filters.marketplace === mp;
                return (
                  <button
                    key={mp}
                    type="button"
                    onClick={() =>
                      setFilters((prev) => ({ ...prev, marketplace: mp }))
                    }
                    className={`rounded-md px-3 py-1 text-xs font-medium transition ${
                      active
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {mp === 'ALL' ? 'Все площадки' : mp}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-7xl space-y-6 px-4 py-6 sm:px-6 lg:px-8">
        {/* Коротко за период — ответы собственнику простыми словами */}
        <section
          aria-label="Коротко за период"
          className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs"
        >
          <p className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-slate-500">
            Коротко за период
          </p>
          <ul className="space-y-1 text-sm text-slate-800">
            {buildInsights(analytics).map((line) => (
              <li key={line}>• {line}</li>
            ))}
          </ul>
        </section>

        {/* Предупреждения о дефиците */}
        {analytics.warnings.length > 0 && (
          <div className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-amber-900">
            <div className="flex items-start gap-3">
              <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-600" />
              <div className="space-y-1">
                <p className="text-sm font-semibold">
                  Обнаружен дефицит товарных остатков при списании FIFO (
                  {analytics.warnings.length})
                </p>
                <ul className="list-disc space-y-0.5 pl-4 text-xs text-amber-800">
                  {analytics.warnings.map((w) => (
                    <li key={w.id}>{w.message}</li>
                  ))}
                </ul>
              </div>
            </div>
          </div>
        )}

        {/* Блок KPI в 1 ряд (5 карточек) */}
        <section
          aria-label="Ключевые показатели"
          className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-5"
        >
          <KpiCard
            title="Чистая прибыль"
            value={formatCurrency(summaryKpis.netProfit)}
            subtitle={`Маржа: ${formatPercent(summaryKpis.marginPct)}`}
            accent={
              summaryKpis.netProfit >= 0 ? 'text-emerald-600' : 'text-rose-600'
            }
            badgeClass={
              summaryKpis.netProfit >= 0
                ? 'bg-emerald-50 text-emerald-700'
                : 'bg-rose-50 text-rose-700'
            }
            icon={<TrendingUp className="h-4 w-4 text-emerald-600" />}
            onClick={() => setActiveKpiDrawer('profit')}
          />

          <KpiCard
            title="Выручка"
            value={formatCurrency(summaryKpis.revenue)}
            subtitle={`Продано: ${summaryKpis.totalSoldQty} шт • ${summaryKpis.salesCount} сдел.`}
            icon={<Wallet className="h-4 w-4 text-blue-600" />}
            onClick={() => setActiveKpiDrawer('revenue')}
          />

          <KpiCard
            title="Себестоимость FIFO"
            value={formatCurrency(summaryKpis.cogs)}
            subtitle={`${formatPercent(summaryKpis.cogsPct)} от выручки`}
            icon={<Layers className="h-4 w-4 text-indigo-600" />}
            onClick={() => setActiveKpiDrawer('cogs')}
          />

          <KpiCard
            title="Расходы площадок"
            value={formatCurrency(summaryKpis.totalExpenses)}
            subtitle={`Ком ${formatCurrency(summaryKpis.commission)} • Лог ${formatCurrency(summaryKpis.logistics)} • Рекл ${formatCurrency(summaryKpis.ads)}`}
            icon={<Receipt className="h-4 w-4 text-amber-600" />}
            onClick={() => setActiveKpiDrawer('expenses')}
          />

          <KpiCard
            title="Деньги в остатках"
            value={formatCurrency(summaryKpis.inventoryValue)}
            subtitle={`${summaryKpis.inventoryQty} шт на ${formatDateRu(filters.dateTo)}`}
            icon={<Package className="h-4 w-4 text-slate-600" />}
            onClick={() => setActiveKpiDrawer('inventory')}
          />
        </section>

        {/* Графики */}
        <section className="grid grid-cols-1 gap-6 lg:grid-cols-3">
          {/* Столбчатый график */}
          <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs lg:col-span-2">
            <div className="mb-4 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <h2 className="text-sm font-semibold text-slate-900">
                  Выручка, Себестоимость, Расходы и Прибыль
                </h2>
                <p className="text-xs text-slate-500">
                  Период: {formatDateRu(filters.dateFrom)} —{' '}
                  {formatDateRu(filters.dateTo)}
                </p>
              </div>
              <div className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5 text-xs">
                <button
                  type="button"
                  onClick={() => setChartGrouping('product')}
                  className={`rounded-md px-2.5 py-1 font-medium transition ${
                    chartGrouping === 'product'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  По товарам
                </button>
                <button
                  type="button"
                  onClick={() => setChartGrouping('marketplace')}
                  className={`rounded-md px-2.5 py-1 font-medium transition ${
                    chartGrouping === 'marketplace'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  По площадкам
                </button>
              </div>
            </div>

            {barChartData.length === 0 ? (
              <div className="flex h-64 items-center justify-center text-sm text-slate-400">
                Нет продаж за выбранный период
              </div>
            ) : (
              <div className="h-64 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart
                    data={barChartData}
                    margin={{ top: 8, right: 12, left: 4, bottom: 0 }}
                  >
                    <CartesianGrid
                      strokeDasharray="3 3"
                      vertical={false}
                      stroke="#e2e8f0"
                    />
                    <XAxis
                      dataKey="name"
                      tick={{ fontSize: 12, fill: '#475569' }}
                      axisLine={{ stroke: '#cbd5e1' }}
                      tickLine={false}
                    />
                    <YAxis
                      tick={{ fontSize: 11, fill: '#64748b' }}
                      axisLine={false}
                      tickLine={false}
                      tickFormatter={(v: number) => `${v} ₽`}
                    />
                    <Tooltip
                      formatter={formatTooltipCurrency}
                      contentStyle={{
                        borderRadius: '0.75rem',
                        borderColor: '#e2e8f0',
                        fontSize: '12px',
                      }}
                    />
                    <Legend wrapperStyle={{ fontSize: '12px' }} />
                    <Bar
                      dataKey="Выручка"
                      fill="#2563eb"
                      radius={[4, 4, 0, 0]}
                    />
                    <Bar
                      dataKey="Себестоимость FIFO"
                      fill="#6366f1"
                      radius={[4, 4, 0, 0]}
                    />
                    <Bar
                      dataKey="Расходы"
                      fill="#f59e0b"
                      radius={[4, 4, 0, 0]}
                    />
                    <Bar
                      dataKey="Прибыль"
                      fill="#10b981"
                      radius={[4, 4, 0, 0]}
                    />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            )}
          </div>

          {/* Диаграмма структуры расходов */}
          <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs">
            <div className="mb-4">
              <h2 className="text-sm font-semibold text-slate-900">
                Структура расходов маркетплейсов
              </h2>
              <p className="text-xs text-slate-500">
                Всего: {formatCurrency(summaryKpis.totalExpenses)} (
                {formatPercent(summaryKpis.expensesPct)} от выручки)
              </p>
            </div>

            {summaryKpis.totalExpenses === 0 ? (
              <div className="flex h-64 items-center justify-center text-sm text-slate-400">
                Нет расходов за период
              </div>
            ) : (
              <div className="flex flex-col items-center">
                <div className="h-44 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <PieChart>
                      <Pie
                        data={analytics.expenseBreakdown}
                        dataKey="amount"
                        nameKey="name"
                        cx="50%"
                        cy="50%"
                        innerRadius={48}
                        outerRadius={72}
                        paddingAngle={3}
                      >
                        {analytics.expenseBreakdown.map((item) => (
                          <Cell key={item.key} fill={item.color} />
                        ))}
                      </Pie>
                      <Tooltip
                        formatter={formatTooltipCurrency}
                        contentStyle={{
                          borderRadius: '0.75rem',
                          borderColor: '#e2e8f0',
                          fontSize: '12px',
                        }}
                      />
                    </PieChart>
                  </ResponsiveContainer>
                </div>

                <div className="mt-2 w-full space-y-2">
                  {analytics.expenseBreakdown.map((item) => (
                    <div
                      key={item.key}
                      className="flex items-center justify-between text-xs"
                    >
                      <div className="flex items-center gap-2">
                        <span
                          className="h-2.5 w-2.5 rounded-full"
                          style={{ backgroundColor: item.color }}
                        />
                        <span className="font-medium text-slate-700">
                          {item.name}
                        </span>
                      </div>
                      <div className="flex items-center gap-2 tabular-nums">
                        <span className="font-semibold text-slate-900">
                          {formatCurrency(item.amount)}
                        </span>
                        <span className="w-12 text-right text-slate-500">
                          {formatPercent(item.sharePct)}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </section>

        {/* Вкладки */}
        <section className="rounded-xl border border-slate-200 bg-white shadow-xs">
          <div className="flex flex-wrap items-center gap-1 border-b border-slate-200 px-4 pt-3">
            <TabButton
              active={activeTab === 'overview'}
              onClick={() => setActiveTab('overview')}
              icon={<BarChart3 className="h-4 w-4" />}
              label="Обзор и товары"
            />
            <TabButton
              active={activeTab === 'inventory'}
              onClick={() => setActiveTab('inventory')}
              icon={<Boxes className="h-4 w-4" />}
              label="Склад (FIFO-партии)"
              badge={`${summaryKpis.inventoryQty} шт`}
            />
            <TabButton
              active={activeTab === 'journal'}
              onClick={() => setActiveTab('journal')}
              icon={<ClipboardList className="h-4 w-4" />}
              label="Журнал операций"
              badge={`${analytics.calculatedSales.length + analytics.purchases.length}`}
            />
            <TabButton
              active={activeTab === 'sql'}
              onClick={() => setActiveTab('sql')}
              icon={<Database className="h-4 w-4" />}
              label="SQL-отчётность"
            />
          </div>

          <div className="p-5">
            {/* Вкладка 1: Обзор и товары */}
            {activeTab === 'overview' && (
              <div className="space-y-6">
                <div>
                  <h3 className="text-sm font-semibold text-slate-900">
                    Эффективность по товарам и маркетплейсам
                  </h3>
                  <p className="text-xs text-slate-500">
                    Остаток показан общий по складу на дату{' '}
                    {formatDateRu(filters.dateTo)}.
                  </p>
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full border-collapse text-left text-sm">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-500">
                        <th className="px-3 py-2.5">Товар</th>
                        <th className="px-3 py-2.5">Площадка</th>
                        <th className="px-3 py-2.5 text-right">Продано</th>
                        <th className="px-3 py-2.5 text-right">Выручка</th>
                        <th className="px-3 py-2.5 text-right">FIFO</th>
                        <th className="px-3 py-2.5 text-right">Расходы</th>
                        <th className="px-3 py-2.5 text-right">Прибыль</th>
                        <th className="px-3 py-2.5 text-right">Маржа</th>
                        <th className="px-3 py-2.5 text-right">
                          Остаток (склад)
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 tabular-nums">
                      {analytics.byProductMarketplace.length === 0 ? (
                        <tr>
                          <td
                            colSpan={9}
                            className="px-3 py-8 text-center text-sm text-slate-400"
                          >
                            Нет продаж, соответствующих выбранным фильтрам
                          </td>
                        </tr>
                      ) : (
                        analytics.byProductMarketplace.map((row) => (
                          <tr
                            key={row.key}
                            className="transition hover:bg-slate-50/80"
                          >
                            <td className="px-3 py-3 font-medium text-slate-900">
                              {row.productName}
                            </td>
                            <td className="px-3 py-3">
                              <MarketplaceBadge marketplace={row.marketplace} />
                            </td>
                            <td className="px-3 py-3 text-right text-slate-700">
                              {row.soldQty} шт
                            </td>
                            <td className="px-3 py-3 text-right font-medium text-slate-900">
                              {formatCurrency(row.revenue)}
                            </td>
                            <td className="px-3 py-3 text-right text-slate-700">
                              {formatCurrency(row.cogs)}
                            </td>
                            <td className="px-3 py-3 text-right text-slate-700">
                              {formatCurrency(row.expenses)}
                            </td>
                            <td
                              className={`px-3 py-3 text-right font-semibold ${
                                row.netProfit >= 0
                                  ? 'text-emerald-600'
                                  : 'text-rose-600'
                              }`}
                            >
                              {formatCurrency(row.netProfit)}
                            </td>
                            <td className="px-3 py-3 text-right text-slate-700">
                              {formatPercent(row.marginPct)}
                            </td>
                            <td className="px-3 py-3 text-right text-slate-600">
                              {row.remainingQty} шт (
                              {formatCurrency(row.remainingValue)})
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                    {analytics.byProductMarketplace.length > 0 && (
                      <tfoot>
                        <tr className="border-t-2 border-slate-200 bg-slate-50 font-semibold text-slate-900 tabular-nums">
                          <td className="px-3 py-3" colSpan={2}>
                            Итого за период
                          </td>
                          <td className="px-3 py-3 text-right">
                            {summaryKpis.totalSoldQty} шт
                          </td>
                          <td className="px-3 py-3 text-right">
                            {formatCurrency(summaryKpis.revenue)}
                          </td>
                          <td className="px-3 py-3 text-right">
                            {formatCurrency(summaryKpis.cogs)}
                          </td>
                          <td className="px-3 py-3 text-right">
                            {formatCurrency(summaryKpis.totalExpenses)}
                          </td>
                          <td className="px-3 py-3 text-right text-emerald-700">
                            {formatCurrency(summaryKpis.netProfit)}
                          </td>
                          <td className="px-3 py-3 text-right">
                            {formatPercent(summaryKpis.marginPct)}
                          </td>
                          <td className="px-3 py-3 text-right">
                            {summaryKpis.inventoryQty} шт (
                            {formatCurrency(summaryKpis.inventoryValue)})
                          </td>
                        </tr>
                      </tfoot>
                    )}
                  </table>
                </div>

                {/* Сводка по площадкам */}
                <div className="grid grid-cols-1 gap-4 pt-2 sm:grid-cols-2">
                  {analytics.byMarketplace.map((mp) => (
                    <div
                      key={mp.marketplace}
                      className="rounded-xl border border-slate-200 bg-slate-50/70 p-4"
                    >
                      <div className="flex items-center justify-between">
                        <MarketplaceBadge marketplace={mp.marketplace} />
                        <span className="text-xs font-medium text-slate-500">
                          {mp.salesCount} сдел. • {mp.soldQty} шт
                        </span>
                      </div>
                      <div className="mt-3 grid grid-cols-3 gap-2 text-xs tabular-nums">
                        <div>
                          <p className="text-slate-500">Выручка</p>
                          <p className="mt-0.5 font-semibold text-slate-900">
                            {formatCurrency(mp.revenue)}
                          </p>
                        </div>
                        <div>
                          <p className="text-slate-500">Расходы</p>
                          <p className="mt-0.5 font-semibold text-slate-900">
                            {formatCurrency(mp.expenses)}
                          </p>
                        </div>
                        <div>
                          <p className="text-slate-500">Прибыль</p>
                          <p className="mt-0.5 font-semibold text-emerald-600">
                            {formatCurrency(mp.netProfit)} (
                            {formatPercent(mp.marginPct)})
                          </p>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Вкладка 2: Склад (FIFO-партии) */}
            {activeTab === 'inventory' && (
              <div className="space-y-4">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                  <div>
                    <h3 className="text-sm font-semibold text-slate-900">
                      Товарные остатки на складе на {formatDateRu(filters.dateTo)}
                    </h3>
                    <p className="text-xs text-slate-500">
                      Остатки рассчитываются по всему складу с учётом всех
                      поступлений и продаж до выбранной даты окончания периода.
                    </p>
                  </div>

                  <div className="flex items-center gap-2">
                    <label
                      htmlFor="inventory-product-filter"
                      className="text-xs font-medium text-slate-600"
                    >
                      Товар:
                    </label>
                    <select
                      id="inventory-product-filter"
                      value={inventoryProductFilter}
                      onChange={(e) =>
                        setInventoryProductFilter(e.target.value)
                      }
                      className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 outline-none focus:border-slate-400"
                    >
                      <option value="ALL">Все товары</option>
                      {products.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="space-y-4">
                  {visibleInventory.map((inv) => (
                    <div
                      key={inv.productId}
                      className="overflow-hidden rounded-xl border border-slate-200"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-50 px-4 py-3">
                        <div className="flex items-center gap-2">
                          <Package className="h-4 w-4 text-slate-500" />
                          <span className="font-semibold text-slate-900">
                            {inv.productName}
                          </span>
                        </div>
                        <div className="flex items-center gap-4 text-xs tabular-nums">
                          <span className="text-slate-600">
                            Остаток:{' '}
                            <strong className="text-slate-900">
                              {inv.totalQuantity} шт
                            </strong>
                          </span>
                          <span className="text-slate-600">
                            Средняя цена:{' '}
                            <strong className="text-slate-900">
                              {formatCurrency(inv.averageUnitCost)}
                            </strong>
                          </span>
                          <span className="rounded-md bg-slate-900 px-2 py-1 font-semibold text-white">
                            {formatCurrency(inv.totalValue)}
                          </span>
                        </div>
                      </div>

                      {inv.batches.length === 0 ? (
                        <div className="px-4 py-4 text-xs text-slate-400">
                          Все партии по этому товару полностью списаны
                        </div>
                      ) : (
                        <div className="overflow-x-auto">
                          <table className="w-full text-left text-xs">
                            <thead>
                              <tr className="border-b border-slate-100 text-slate-500">
                                <th className="px-4 py-2 font-medium">
                                  Дата партии
                                </th>
                                <th className="px-4 py-2 text-right font-medium">
                                  Начальное кол-во
                                </th>
                                <th className="px-4 py-2 text-right font-medium">
                                  Осталось
                                </th>
                                <th className="px-4 py-2 text-right font-medium">
                                  Цена закупки
                                </th>
                                <th className="px-4 py-2 text-right font-medium">
                                  Стоимость остатка
                                </th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-100 tabular-nums">
                              {inv.batches.map((b) => (
                                <tr key={b.batchId}>
                                  <td className="px-4 py-2.5 text-slate-700">
                                    {formatDateRu(b.date)}
                                  </td>
                                  <td className="px-4 py-2.5 text-right text-slate-500">
                                    {b.initialQuantity} шт
                                  </td>
                                  <td className="px-4 py-2.5 text-right font-medium text-slate-900">
                                    {b.remainingQuantity} шт
                                  </td>
                                  <td className="px-4 py-2.5 text-right text-slate-700">
                                    {formatCurrency(b.unitCost)}
                                  </td>
                                  <td className="px-4 py-2.5 text-right font-semibold text-slate-900">
                                    {formatCurrency(b.remainingValue)}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Вкладка 3: Журнал операций */}
            {activeTab === 'journal' && (
              <div className="space-y-6">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                  <div>
                    <h3 className="text-sm font-semibold text-slate-900">
                      Журнал продаж и поступлений
                    </h3>
                    <p className="text-xs text-slate-500">
                      Нажмите на любую строку продажи, чтобы открыть пошаговую
                      расшифровку FIFO и чистой прибыли.
                    </p>
                  </div>
                  <div className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5 text-xs">
                    {(
                      [
                        ['all', 'Все операции'],
                        ['sales', 'Только продажи'],
                        ['purchases', 'Только поступления'],
                      ] as const
                    ).map(([key, label]) => (
                      <button
                        key={key}
                        type="button"
                        onClick={() => setJournalFilter(key)}
                        className={`rounded-md px-2.5 py-1 font-medium transition ${
                          journalFilter === key
                            ? 'bg-white text-slate-900 shadow-xs'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Таблица продаж */}
                {(journalFilter === 'all' || journalFilter === 'sales') && (
                  <div className="space-y-2">
                    <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                      Продажи ({analytics.calculatedSales.length})
                    </h4>
                    <div className="overflow-x-auto rounded-xl border border-slate-200">
                      <table className="w-full text-left text-sm">
                        <thead>
                          <tr className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-500">
                            <th className="px-3 py-2.5">Дата</th>
                            <th className="px-3 py-2.5">Площадка</th>
                            <th className="px-3 py-2.5">Товар</th>
                            <th className="px-3 py-2.5 text-right">Кол-во</th>
                            <th className="px-3 py-2.5 text-right">Выручка</th>
                            <th className="px-3 py-2.5 text-right">FIFO</th>
                            <th className="px-3 py-2.5 text-right">Расходы</th>
                            <th className="px-3 py-2.5 text-right">Прибыль</th>
                            <th className="px-3 py-2.5 text-right">Маржа</th>
                            <th className="px-3 py-2.5" />
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 tabular-nums">
                          {analytics.calculatedSales.length === 0 ? (
                            <tr>
                              <td
                                colSpan={10}
                                className="px-3 py-6 text-center text-xs text-slate-400"
                              >
                                Нет продаж за выбранный период
                              </td>
                            </tr>
                          ) : (
                            analytics.calculatedSales.map((sale) => (
                              <tr
                                key={sale.id}
                                onClick={() => setSelectedSale(sale)}
                                className="cursor-pointer transition hover:bg-blue-50/40"
                              >
                                <td className="px-3 py-3 text-slate-700">
                                  {formatDateRu(sale.date)}
                                </td>
                                <td className="px-3 py-3">
                                  <MarketplaceBadge
                                    marketplace={sale.marketplace}
                                  />
                                </td>
                                <td className="px-3 py-3 font-medium text-slate-900">
                                  <div className="flex items-center gap-1.5">
                                    <span>{sale.productName}</span>
                                    {sale.hasShortfall && (
                                      <span
                                        title={`Дефицит ${sale.shortfallQty} шт`}
                                        className="inline-flex items-center rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800"
                                      >
                                        Дефицит -{sale.shortfallQty}
                                      </span>
                                    )}
                                  </div>
                                </td>
                                <td className="px-3 py-3 text-right text-slate-700">
                                  {sale.quantity} шт ×{' '}
                                  {formatCurrency(sale.unitPrice)}
                                </td>
                                <td className="px-3 py-3 text-right font-medium text-slate-900">
                                  {formatCurrency(sale.revenue)}
                                </td>
                                <td className="px-3 py-3 text-right text-slate-700">
                                  {formatCurrency(sale.cogs)}
                                </td>
                                <td className="px-3 py-3 text-right text-slate-700">
                                  {formatCurrency(sale.totalExpenses)}
                                </td>
                                <td
                                  className={`px-3 py-3 text-right font-semibold ${
                                    sale.netProfit >= 0
                                      ? 'text-emerald-600'
                                      : 'text-rose-600'
                                  }`}
                                >
                                  {formatCurrency(sale.netProfit)}
                                </td>
                                <td className="px-3 py-3 text-right text-slate-600">
                                  {formatPercent(sale.marginPct)}
                                </td>
                                <td className="px-3 py-3 text-right text-slate-400">
                                  <div className="flex items-center justify-end gap-2">
                                    <button
                                      type="button"
                                      title="Удалить продажу"
                                      aria-label="Удалить продажу"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        handleDeleteSale(sale);
                                      }}
                                      className="rounded p-1 hover:bg-rose-50 hover:text-rose-600"
                                    >
                                      <Trash2 className="h-4 w-4" />
                                    </button>
                                    <ChevronRight className="h-4 w-4" />
                                  </div>
                                </td>
                              </tr>
                            ))
                          )}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}

                {/* Таблица поступлений */}
                {(journalFilter === 'all' || journalFilter === 'purchases') && (
                  <div className="space-y-2">
                    <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                      Поступления на склад ({analytics.purchases.length})
                    </h4>
                    <div className="overflow-x-auto rounded-xl border border-slate-200">
                      <table className="w-full text-left text-sm">
                        <thead>
                          <tr className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-500">
                            <th className="px-3 py-2.5">Дата</th>
                            <th className="px-3 py-2.5">Товар</th>
                            <th className="px-3 py-2.5 text-right">Кол-во</th>
                            <th className="px-3 py-2.5 text-right">
                              Цена закупки
                            </th>
                            <th className="px-3 py-2.5 text-right">
                              Сумма партии
                            </th>
                            <th className="px-3 py-2.5" />
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 tabular-nums">
                          {analytics.purchases.length === 0 ? (
                            <tr>
                              <td
                                colSpan={6}
                                className="px-3 py-6 text-center text-xs text-slate-400"
                              >
                                Нет поступлений в выбранном диапазоне дат
                              </td>
                            </tr>
                          ) : (
                            analytics.purchases.map((p) => (
                              <tr key={p.id}>
                                <td className="px-3 py-3 text-slate-700">
                                  {formatDateRu(p.date)}
                                </td>
                                <td className="px-3 py-3 font-medium text-slate-900">
                                  {p.productName}
                                </td>
                                <td className="px-3 py-3 text-right text-slate-700">
                                  {p.quantity} шт
                                </td>
                                <td className="px-3 py-3 text-right text-slate-700">
                                  {formatCurrency(p.unitCost)}
                                </td>
                                <td className="px-3 py-3 text-right font-semibold text-slate-900">
                                  {formatCurrency(
                                    roundMoney(p.quantity * p.unitCost)
                                  )}
                                </td>
                                <td className="px-3 py-3 text-right text-slate-400">
                                  <button
                                    type="button"
                                    title="Удалить поступление"
                                    aria-label="Удалить поступление"
                                    onClick={() => handleDeletePurchase(p)}
                                    className="rounded p-1 hover:bg-rose-50 hover:text-rose-600"
                                  >
                                    <Trash2 className="h-4 w-4" />
                                  </button>
                                </td>
                              </tr>
                            ))
                          )}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Вкладка 4: SQL-отчётность */}
            {activeTab === 'sql' && (
              <div className="space-y-4">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                  <div>
                    <h3 className="text-sm font-semibold text-slate-900">
                      SQL-запросы управленческой отчётности
                    </h3>
                    <p className="text-xs text-slate-500">
                      Исходный код подключается напрямую из файлов{' '}
                      <code className="rounded bg-slate-100 px-1 py-0.5">
                        sql/reporting_queries.sql
                      </code>{' '}
                      и{' '}
                      <code className="rounded bg-slate-100 px-1 py-0.5">
                        sql/schema.sql
                      </code>{' '}
                      — запросы №1 и №4 ниже выполняются в браузере на текущих данных и
                      фильтрах, тот же код сверяется с движком FIFO в автотестах.
                    </p>
                  </div>

                  <div className="flex items-center gap-2">
                    <div className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5 text-xs">
                      <button
                        type="button"
                        onClick={() => setSqlViewMode('reporting')}
                        className={`rounded-md px-2.5 py-1 font-medium transition ${
                          sqlViewMode === 'reporting'
                            ? 'bg-white text-slate-900 shadow-xs'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        reporting_queries.sql
                      </button>
                      <button
                        type="button"
                        onClick={() => setSqlViewMode('schema')}
                        className={`rounded-md px-2.5 py-1 font-medium transition ${
                          sqlViewMode === 'schema'
                            ? 'bg-white text-slate-900 shadow-xs'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        schema.sql
                      </button>
                    </div>

                    <button
                      type="button"
                      onClick={() => {
                        void handleCopySql();
                      }}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-slate-50"
                    >
                      {copiedSql ? (
                        <>
                          <Check className="h-3.5 w-3.5 text-emerald-600" />
                          Скопировано
                        </>
                      ) : (
                        <>
                          <Copy className="h-3.5 w-3.5" />
                          Скопировать SQL
                        </>
                      )}
                    </button>
                  </div>
                </div>

                <SqlLivePanel
                  purchases={purchases}
                  sales={sales}
                  filters={filters}
                  kpis={summaryKpis}
                />

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs">
                    <p className="font-semibold text-slate-900">
                      Запрос №1 — Управленческий отчёт (P&amp;L)
                    </p>
                    <p className="mt-1 text-slate-600">
                      Агрегирует выручку, партионную себестоимость FIFO из{' '}
                      <code>sale_batch_allocations</code>, расходы площадок,
                      чистую прибыль и маржинальность за выбранный период.
                    </p>
                  </div>
                  <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs">
                    <p className="font-semibold text-slate-900">
                      Запрос №2 — Оценка товарных остатков
                    </p>
                    <p className="mt-1 text-slate-600">
                      Вычитает списанные количества по партиям из начальных
                      поступлений и считает актуальную стоимость склада в рублях.
                    </p>
                  </div>
                </div>

                <pre className="max-h-[480px] overflow-auto rounded-xl border border-slate-800 bg-slate-900 p-4 font-mono text-xs leading-relaxed text-slate-100">
                  <code>
                    {sqlViewMode === 'reporting' ? reportingSql : schemaSql}
                  </code>
                </pre>
              </div>
            )}
          </div>
        </section>
      </main>

      {/* Панель расшифровки конкретной продажи */}
      {selectedSale && (
        <SaleBreakdownDrawer
          sale={selectedSale}
          onClose={() => setSelectedSale(null)}
        />
      )}

      {/* Панель расшифровки KPI-карточки */}
      {activeKpiDrawer && (
        <KpiBreakdownDrawer
          kpiKey={activeKpiDrawer}
          analytics={analytics}
          filters={filters}
          onSelectSale={(sale) => {
            setActiveKpiDrawer(null);
            setSelectedSale(sale);
          }}
          onClose={() => setActiveKpiDrawer(null)}
        />
      )}

      {/* Модалка «+ Поступление» */}
      {isPurchaseModalOpen && (
        <PurchaseModal
          products={products}
          defaultDate={filters.dateTo}
          onSubmit={handleAddPurchase}
          onClose={() => setIsPurchaseModalOpen(false)}
        />
      )}

      {/* Модалка «+ Продажа» */}
      {isSaleModalOpen && (
        <SaleModal
          products={products}
          purchases={purchases}
          sales={sales}
          defaultDate={filters.dateTo}
          onSubmit={handleAddSale}
          onClose={() => setIsSaleModalOpen(false)}
        />
      )}
    </div>
  );
}

interface KpiCardProps {
  title: string;
  value: string;
  subtitle: string;
  icon: React.ReactNode;
  accent?: string;
  badgeClass?: string;
  onClick: () => void;
}

function KpiCard({
  title,
  value,
  subtitle,
  icon,
  accent,
  badgeClass,
  onClick,
}: KpiCardProps): React.ReactElement {
  return (
    <button
      type="button"
      onClick={onClick}
      className="group flex flex-col justify-between rounded-xl border border-slate-200 bg-white p-4 text-left shadow-xs transition hover:border-slate-300 hover:shadow-sm"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-slate-500">{title}</span>
        <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-slate-50">
          {icon}
        </span>
      </div>
      <div className="mt-2">
        <p
          className={`text-xl font-bold tracking-tight tabular-nums ${
            accent ?? 'text-slate-900'
          }`}
        >
          {value}
        </p>
        <div className="mt-1.5 flex items-center justify-between gap-1">
          <span
            className={`truncate rounded text-[11px] font-medium tabular-nums ${
              badgeClass ? `${badgeClass} px-1.5 py-0.5` : 'text-slate-500'
            }`}
          >
            {subtitle}
          </span>
          <Info className="h-3.5 w-3.5 shrink-0 text-slate-300 transition group-hover:text-slate-500" />
        </div>
      </div>
    </button>
  );
}

interface TabButtonProps {
  active: boolean;
  onClick: () => void;
  icon: React.ReactNode;
  label: string;
  badge?: string;
}

function TabButton({
  active,
  onClick,
  icon,
  label,
  badge,
}: TabButtonProps): React.ReactElement {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`inline-flex items-center gap-2 border-b-2 px-3 py-2.5 text-sm font-medium transition ${
        active
          ? 'border-slate-900 text-slate-900'
          : 'border-transparent text-slate-500 hover:border-slate-300 hover:text-slate-800'
      }`}
    >
      {icon}
      <span>{label}</span>
      {badge && (
        <span
          className={`rounded-full px-2 py-0.5 text-[11px] tabular-nums ${
            active
              ? 'bg-slate-900 text-white'
              : 'bg-slate-100 text-slate-600'
          }`}
        >
          {badge}
        </span>
      )}
    </button>
  );
}

function MarketplaceBadge({
  marketplace,
}: {
  marketplace: Marketplace;
}): React.ReactElement {
  const meta = MARKETPLACE_META[marketplace];
  return (
    <span
      className={`inline-flex items-center rounded-md px-2 py-0.5 text-xs font-semibold ${meta.badgeClass}`}
    >
      {meta.name}
    </span>
  );
}

function SaleBreakdownDrawer({
  sale,
  onClose,
}: {
  sale: CalculatedSale;
  onClose: () => void;
}): React.ReactElement {
  return (
    <div className="fixed inset-0 z-40 flex justify-end bg-slate-900/40 backdrop-blur-[1px]">
      <div className="flex h-full w-full max-w-lg flex-col bg-white shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
          <div>
            <h3 className="text-base font-semibold text-slate-900">
              Расшифровка расчёта продажи
            </h3>
            <p className="text-xs text-slate-500">
              {formatDateRu(sale.date)} • {sale.productName}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="flex-1 space-y-5 overflow-y-auto p-5 text-sm">
          <div className="flex items-center justify-between rounded-xl border border-slate-200 bg-slate-50 p-3">
            <MarketplaceBadge marketplace={sale.marketplace} />
            <span className="font-medium text-slate-700 tabular-nums">
              {sale.quantity} шт × {formatCurrency(sale.unitPrice)}
            </span>
          </div>

          {sale.hasShortfall && (
            <div className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900">
              Внимание: продано на <strong>{sale.shortfallQty} шт</strong> больше
              доступного остатка. Недостающее количество учтено с нулевой
              себестоимостью.
            </div>
          )}

          {/* Пошаговая формула */}
          <div className="space-y-3 rounded-xl border border-slate-200 p-4 tabular-nums">
            <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
              Пошаговая формула
            </p>

            <div className="flex items-center justify-between">
              <span className="text-slate-700">
                1. Выручка ({sale.quantity} шт × {formatCurrency(sale.unitPrice)}
                )
              </span>
              <span className="font-semibold text-slate-900">
                {formatCurrency(sale.revenue)}
              </span>
            </div>

            <div className="border-t border-slate-100 pt-3">
              <div className="flex items-center justify-between">
                <span className="text-slate-700">
                  2. Себестоимость FIFO (списанные партии)
                </span>
                <span className="font-semibold text-rose-600">
                  − {formatCurrency(sale.cogs)}
                </span>
              </div>
              <ul className="mt-2 space-y-1 rounded-lg bg-slate-50 p-2.5 text-xs text-slate-600">
                {sale.allocations.length === 0 ? (
                  <li>Нет доступных партий для списания</li>
                ) : (
                  sale.allocations.map((alloc) => (
                    <li
                      key={`${alloc.batchId}-${alloc.batchDate}`}
                      className="flex items-center justify-between"
                    >
                      <span>
                        Партия от {formatDateRu(alloc.batchDate)}:{' '}
                        {alloc.quantity} шт × {formatCurrency(alloc.unitCost)}
                      </span>
                      <span className="font-medium text-slate-900">
                        {formatCurrency(alloc.totalCost)}
                      </span>
                    </li>
                  ))
                )}
              </ul>
            </div>

            <div className="border-t border-slate-100 pt-3">
              <div className="flex items-center justify-between">
                <span className="text-slate-700">3. Расходы площадки</span>
                <span className="font-semibold text-rose-600">
                  − {formatCurrency(sale.totalExpenses)}
                </span>
              </div>
              <ul className="mt-2 space-y-1 rounded-lg bg-slate-50 p-2.5 text-xs text-slate-600">
                <li className="flex justify-between">
                  <span>Комиссия</span>
                  <span className="font-medium text-slate-900">
                    {formatCurrency(sale.commission)}
                  </span>
                </li>
                <li className="flex justify-between">
                  <span>Логистика</span>
                  <span className="font-medium text-slate-900">
                    {formatCurrency(sale.logistics)}
                  </span>
                </li>
                <li className="flex justify-between">
                  <span>Реклама</span>
                  <span className="font-medium text-slate-900">
                    {formatCurrency(sale.ads)}
                  </span>
                </li>
              </ul>
            </div>

            <div className="border-t-2 border-slate-200 pt-3">
              <div className="flex items-center justify-between text-base font-bold">
                <span className="text-slate-900">= Чистая прибыль</span>
                <span
                  className={
                    sale.netProfit >= 0 ? 'text-emerald-600' : 'text-rose-600'
                  }
                >
                  {formatCurrency(sale.netProfit)}
                </span>
              </div>
              <p className="mt-1 text-right text-xs text-slate-500">
                Маржа: {formatCurrency(sale.netProfit)} /{' '}
                {formatCurrency(sale.revenue)} ={' '}
                <strong className="text-slate-800">
                  {formatPercent(sale.marginPct)}
                </strong>
              </p>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function KpiBreakdownDrawer({
  kpiKey,
  analytics,
  filters,
  onSelectSale,
  onClose,
}: {
  kpiKey: KpiDrawerKey;
  analytics: ReturnType<typeof calculateAnalytics>;
  filters: AnalyticsFilters;
  onSelectSale: (sale: CalculatedSale) => void;
  onClose: () => void;
}): React.ReactElement {
  const { summaryKpis } = analytics;

  const metaByKey: Record<
    KpiDrawerKey,
    { title: string; formula: string; expression: string; total: string }
  > = {
    profit: {
      title: 'Чистая прибыль',
      formula: 'Выручка − Себестоимость FIFO − Расходы маркетплейсов',
      expression: `${formatCurrency(summaryKpis.revenue)} − ${formatCurrency(summaryKpis.cogs)} − ${formatCurrency(summaryKpis.totalExpenses)}`,
      total: `${formatCurrency(summaryKpis.netProfit)} (маржа ${formatPercent(summaryKpis.marginPct)})`,
    },
    revenue: {
      title: 'Выручка',
      formula: 'Сумма (Количество × Цена продажи) по всем сделкам за период',
      expression: `${summaryKpis.salesCount} сделок, ${summaryKpis.totalSoldQty} шт`,
      total: formatCurrency(summaryKpis.revenue),
    },
    cogs: {
      title: 'Себестоимость FIFO',
      formula:
        'Списание остатков строго от самых ранних партий закупки к поздним',
      expression: `${formatPercent(summaryKpis.cogsPct)} от выручки за период`,
      total: formatCurrency(summaryKpis.cogs),
    },
    expenses: {
      title: 'Расходы маркетплейсов',
      formula: 'Комиссия + Логистика + Реклама',
      expression: `${formatCurrency(summaryKpis.commission)} + ${formatCurrency(summaryKpis.logistics)} + ${formatCurrency(summaryKpis.ads)}`,
      total: formatCurrency(summaryKpis.totalExpenses),
    },
    inventory: {
      title: 'Деньги в товарных остатках',
      formula: 'Сумма (Остаток по партии × Цена закупки партии) на дату конца периода',
      expression: `Состояние склада на ${formatDateRu(filters.dateTo)}: ${summaryKpis.inventoryQty} шт`,
      total: formatCurrency(summaryKpis.inventoryValue),
    },
  };

  const meta = metaByKey[kpiKey];

  return (
    <div className="fixed inset-0 z-40 flex justify-end bg-slate-900/40 backdrop-blur-[1px]">
      <div className="flex h-full w-full max-w-lg flex-col bg-white shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
          <div>
            <h3 className="text-base font-semibold text-slate-900">
              Расшифровка KPI: {meta.title}
            </h3>
            <p className="text-xs text-slate-500">
              {formatDateRu(filters.dateFrom)} — {formatDateRu(filters.dateTo)}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="flex-1 space-y-5 overflow-y-auto p-5 text-sm">
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-4">
            <p className="text-xs font-medium text-slate-500">Формула</p>
            <p className="mt-1 font-medium text-slate-900">{meta.formula}</p>
            <p className="mt-2 text-xs text-slate-600 tabular-nums">
              {meta.expression}
            </p>
            <p className="mt-2 text-lg font-bold text-slate-900 tabular-nums">
              = {meta.total}
            </p>
          </div>

          {kpiKey === 'inventory' ? (
            <div className="space-y-3">
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                Оставшиеся партии на складе
              </p>
              {analytics.inventoryByProduct.map((inv) => (
                <div
                  key={inv.productId}
                  className="rounded-xl border border-slate-200 p-3 text-xs tabular-nums"
                >
                  <div className="flex items-center justify-between font-semibold text-slate-900">
                    <span>{inv.productName}</span>
                    <span>
                      {inv.totalQuantity} шт • {formatCurrency(inv.totalValue)}
                    </span>
                  </div>
                  <div className="mt-2 space-y-1 text-slate-600">
                    {inv.batches.length === 0 ? (
                      <p className="text-slate-400">Остаток 0 шт</p>
                    ) : (
                      inv.batches.map((b) => (
                        <div
                          key={b.batchId}
                          className="flex justify-between"
                        >
                          <span>
                            Партия {formatDateRu(b.date)}: {b.remainingQuantity}{' '}
                            шт × {formatCurrency(b.unitCost)}
                          </span>
                          <span className="font-medium text-slate-800">
                            {formatCurrency(b.remainingValue)}
                          </span>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="space-y-2">
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                Операции, из которых сложился показатель (
                {analytics.calculatedSales.length})
              </p>
              {analytics.calculatedSales.length === 0 ? (
                <p className="text-xs text-slate-400">
                  За выбранный период нет операций
                </p>
              ) : (
                analytics.calculatedSales.map((sale) => {
                  const metricValue =
                    kpiKey === 'profit'
                      ? sale.netProfit
                      : kpiKey === 'revenue'
                        ? sale.revenue
                        : kpiKey === 'cogs'
                          ? sale.cogs
                          : sale.totalExpenses;
                  return (
                    <button
                      key={sale.id}
                      type="button"
                      onClick={() => onSelectSale(sale)}
                      className="flex w-full items-center justify-between rounded-xl border border-slate-200 p-3 text-left text-xs transition hover:border-slate-300 hover:bg-slate-50"
                    >
                      <div>
                        <div className="flex items-center gap-2">
                          <span className="font-semibold text-slate-900">
                            {sale.productName}
                          </span>
                          <MarketplaceBadge marketplace={sale.marketplace} />
                        </div>
                        <p className="mt-1 text-slate-500">
                          {formatDateRu(sale.date)} • {sale.quantity} шт
                        </p>
                      </div>
                      <div className="flex items-center gap-1.5 font-semibold text-slate-900 tabular-nums">
                        <span>{formatCurrency(metricValue)}</span>
                        <ChevronRight className="h-4 w-4 text-slate-400" />
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function PurchaseModal({
  products,
  defaultDate,
  onSubmit,
  onClose,
}: {
  products: Array<{ id: string; name: string }>;
  defaultDate: string;
  onSubmit: (payload: Omit<PurchaseBatch, 'id' | 'createdAt'>) => void;
  onClose: () => void;
}): React.ReactElement {
  const [date, setDate] = useState<string>(defaultDate);
  const [selectedProductId, setSelectedProductId] = useState<string>(
    products[0]?.id ?? '__new__'
  );
  const [newProductName, setNewProductName] = useState<string>('');
  const [quantity, setQuantity] = useState<string>('2');
  const [unitCost, setUnitCost] = useState<string>('1000');
  const [error, setError] = useState<string>('');

  const isCreatingNew = selectedProductId === '__new__';
  const parsedQty = Number(quantity);
  const parsedCost = Number(unitCost);
  const previewTotal =
    Number.isFinite(parsedQty) &&
    Number.isFinite(parsedCost) &&
    parsedQty > 0 &&
    parsedCost >= 0
      ? roundMoney(parsedQty * parsedCost)
      : 0;

  const handleSubmit = (e: React.FormEvent<HTMLFormElement>): void => {
    e.preventDefault();
    if (!date) {
      setError('Укажите дату поступления.');
      return;
    }

    let productId = selectedProductId;
    let productName =
      products.find((p) => p.id === selectedProductId)?.name ?? '';

    if (isCreatingNew) {
      const trimmed = newProductName.trim();
      if (!trimmed) {
        setError('Введите название нового товара.');
        return;
      }
      productId = `prod-${Date.now()}`;
      productName = trimmed;
    }

    if (!Number.isInteger(parsedQty) || parsedQty <= 0) {
      setError('Количество должно быть целым числом больше 0.');
      return;
    }
    if (!Number.isFinite(parsedCost) || parsedCost < 0) {
      setError('Цена закупки не может быть отрицательной.');
      return;
    }

    onSubmit({
      date,
      productId,
      productName,
      quantity: parsedQty,
      unitCost: roundMoney(parsedCost),
    });
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-[1px]">
      <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white shadow-xl">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
          <h3 className="text-base font-semibold text-slate-900">
            Новое поступление на склад
          </h3>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4 p-5 text-sm">
          {error && (
            <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
              {error}
            </div>
          )}

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-700">
              Дата поступления
            </label>
            <input
              type="date"
              value={date}
              onChange={(e) => setDate(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-slate-900"
              required
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-700">
              Товар
            </label>
            <select
              value={selectedProductId}
              onChange={(e) => setSelectedProductId(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-slate-900"
            >
              {products.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
              <option value="__new__">+ Создать новый товар...</option>
            </select>
          </div>

          {isCreatingNew && (
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">
                Название нового товара
              </label>
              <input
                type="text"
                value={newProductName}
                onChange={(e) => setNewProductName(e.target.value)}
                placeholder="Например: Товар В"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-slate-900"
                required
              />
            </div>
          )}

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">
                Количество (шт)
              </label>
              <input
                type="number"
                min={1}
                step={1}
                value={quantity}
                onChange={(e) => setQuantity(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm tabular-nums outline-none focus:border-slate-900"
                required
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">
                Цена закупки (₽)
              </label>
              <input
                type="number"
                min={0}
                step="0.01"
                value={unitCost}
                onChange={(e) => setUnitCost(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm tabular-nums outline-none focus:border-slate-900"
                required
              />
            </div>
          </div>

          <div className="flex items-center justify-between rounded-lg bg-slate-50 px-3 py-2.5 text-xs">
            <span className="text-slate-500">Сумма партии:</span>
            <span className="font-semibold text-slate-900 tabular-nums">
              {formatCurrency(previewTotal)}
            </span>
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-slate-200 px-4 py-2 text-sm font-medium text-slate-600 hover:bg-slate-50"
            >
              Отмена
            </button>
            <button
              type="submit"
              className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800"
            >
              Добавить партию
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

function SaleModal({
  products,
  purchases,
  sales,
  defaultDate,
  onSubmit,
  onClose,
}: {
  products: Array<{ id: string; name: string }>;
  purchases: PurchaseBatch[];
  sales: SaleRecord[];
  defaultDate: string;
  onSubmit: (payload: Omit<SaleRecord, 'id' | 'createdAt'>) => void;
  onClose: () => void;
}): React.ReactElement {
  const [date, setDate] = useState<string>(defaultDate);
  const [marketplace, setMarketplace] = useState<Marketplace>('Ozon');
  const [productId, setProductId] = useState<string>(products[0]?.id ?? '');
  const [quantity, setQuantity] = useState<string>('1');
  const [unitPrice, setUnitPrice] = useState<string>('1500');
  const [commission, setCommission] = useState<string>('150');
  const [logistics, setLogistics] = useState<string>('60');
  const [ads, setAds] = useState<string>('80');
  const [error, setError] = useState<string>('');

  const stockByProduct = useMemo(
    () => getAvailableStockByProduct(purchases, sales, date || undefined),
    [purchases, sales, date]
  );

  const selectedStock = stockByProduct[productId] ?? 0;
  const parsedQty = Number(quantity);
  const parsedPrice = Number(unitPrice);
  const parsedCommission = Number(commission);
  const parsedLogistics = Number(logistics);
  const parsedAds = Number(ads);

  const previewRevenue =
    Number.isFinite(parsedQty) &&
    Number.isFinite(parsedPrice) &&
    parsedQty > 0 &&
    parsedPrice >= 0
      ? roundMoney(parsedQty * parsedPrice)
      : 0;
  const previewExpenses = roundMoney(
    (Number.isFinite(parsedCommission) ? parsedCommission : 0) +
      (Number.isFinite(parsedLogistics) ? parsedLogistics : 0) +
      (Number.isFinite(parsedAds) ? parsedAds : 0)
  );
  const exceedsStock = Number.isFinite(parsedQty) && parsedQty > selectedStock;

  const handleSubmit = (e: React.FormEvent<HTMLFormElement>): void => {
    e.preventDefault();
    if (!date) {
      setError('Укажите дату продажи.');
      return;
    }
    const product = products.find((p) => p.id === productId);
    if (!product) {
      setError('Выберите товар.');
      return;
    }
    if (!Number.isInteger(parsedQty) || parsedQty <= 0) {
      setError('Количество должно быть целым числом больше 0.');
      return;
    }
    if (!Number.isFinite(parsedPrice) || parsedPrice < 0) {
      setError('Цена продажи не может быть отрицательной.');
      return;
    }
    if (
      !Number.isFinite(parsedCommission) ||
      parsedCommission < 0 ||
      !Number.isFinite(parsedLogistics) ||
      parsedLogistics < 0 ||
      !Number.isFinite(parsedAds) ||
      parsedAds < 0
    ) {
      setError('Расходы не могут быть отрицательными.');
      return;
    }

    onSubmit({
      date,
      marketplace,
      productId: product.id,
      productName: product.name,
      quantity: parsedQty,
      unitPrice: roundMoney(parsedPrice),
      commission: roundMoney(parsedCommission),
      logistics: roundMoney(parsedLogistics),
      ads: roundMoney(parsedAds),
    });
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-[1px]">
      <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white shadow-xl">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
          <h3 className="text-base font-semibold text-slate-900">
            Новая продажа
          </h3>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4 p-5 text-sm">
          {error && (
            <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
              {error}
            </div>
          )}

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">
                Дата продажи
              </label>
              <input
                type="date"
                value={date}
                onChange={(e) => setDate(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-slate-900"
                required
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">
                Площадка
              </label>
              <div className="grid grid-cols-2 gap-1.5">
                {(['Ozon', 'WB'] as Marketplace[]).map((mp) => (
                  <button
                    key={mp}
                    type="button"
                    onClick={() => setMarketplace(mp)}
                    className={`rounded-lg border px-2 py-2 text-xs font-semibold transition ${
                      marketplace === mp
                        ? mp === 'Ozon'
                          ? 'border-blue-600 bg-blue-600 text-white'
                          : 'border-purple-600 bg-purple-600 text-white'
                        : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                    }`}
                  >
                    {mp}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div>
            <div className="mb-1 flex items-center justify-between">
              <label className="text-xs font-medium text-slate-700">
                Товар
              </label>
              <span
                className={`text-xs font-medium tabular-nums ${
                  selectedStock > 0 ? 'text-emerald-600' : 'text-amber-600'
                }`}
              >
                Доступно на {formatDateRu(date)}: {selectedStock} шт
              </span>
            </div>
            <select
              value={productId}
              onChange={(e) => setProductId(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-slate-900"
            >
              {products.map((p) => {
                const qty = stockByProduct[p.id] ?? 0;
                return (
                  <option key={p.id} value={p.id}>
                    {p.name} (остаток: {qty} шт)
                  </option>
                );
              })}
            </select>
          </div>

          {exceedsStock && (
            <div className="flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-800">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
              <span>
                Указанное количество превышает остаток ({selectedStock} шт).
                Продажа сохранится с фиксацией дефицита в предупреждениях.
              </span>
            </div>
          )}

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">
                Количество (шт)
              </label>
              <input
                type="number"
                min={1}
                step={1}
                value={quantity}
                onChange={(e) => setQuantity(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm tabular-nums outline-none focus:border-slate-900"
                required
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">
                Цена за 1 шт (₽)
              </label>
              <input
                type="number"
                min={0}
                step="0.01"
                value={unitPrice}
                onChange={(e) => setUnitPrice(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm tabular-nums outline-none focus:border-slate-900"
                required
              />
            </div>
          </div>

          <div className="grid grid-cols-3 gap-2">
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">
                Комиссия (₽)
              </label>
              <input
                type="number"
                min={0}
                step="0.01"
                value={commission}
                onChange={(e) => setCommission(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-2.5 py-2 text-sm tabular-nums outline-none focus:border-slate-900"
                required
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">
                Логистика (₽)
              </label>
              <input
                type="number"
                min={0}
                step="0.01"
                value={logistics}
                onChange={(e) => setLogistics(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-2.5 py-2 text-sm tabular-nums outline-none focus:border-slate-900"
                required
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">
                Реклама (₽)
              </label>
              <input
                type="number"
                min={0}
                step="0.01"
                value={ads}
                onChange={(e) => setAds(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-2.5 py-2 text-sm tabular-nums outline-none focus:border-slate-900"
                required
              />
            </div>
          </div>

          <div className="flex items-center justify-between rounded-lg bg-slate-50 px-3 py-2.5 text-xs tabular-nums">
            <span className="text-slate-600">
              Выручка:{' '}
              <strong className="text-slate-900">
                {formatCurrency(previewRevenue)}
              </strong>
            </span>
            <span className="text-slate-600">
              Расходы:{' '}
              <strong className="text-slate-900">
                {formatCurrency(previewExpenses)}
              </strong>
            </span>
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-slate-200 px-4 py-2 text-sm font-medium text-slate-600 hover:bg-slate-50"
            >
              Отмена
            </button>
            <button
              type="submit"
              className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800"
            >
              Сохранить продажу
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}