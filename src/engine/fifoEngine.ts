import type {
  AnalyticsFilters,
  AnalyticsResult,
  CalculatedSale,
  EngineWarning,
  ExpenseBreakdownItem,
  FifoAllocation,
  Marketplace,
  MarketplacePerformanceRow,
  ProductInventory,
  ProductMarketplaceRow,
  ProductPerformanceRow,
  PurchaseBatch,
  RemainingBatch,
  SaleRecord,
  SummaryKpis,
} from './types';

interface MutableBatch {
  batchId: string;
  date: string;
  productId: string;
  productName: string;
  initialQuantity: number;
  remainingQuantity: number;
  unitCost: number;
}

type TimelineEvent =
  | {
      kind: 'purchase';
      date: string;
      createdAt: number;
      originalIndex: number;
      data: PurchaseBatch;
    }
  | {
      kind: 'sale';
      date: string;
      createdAt: number;
      originalIndex: number;
      data: SaleRecord;
    };

export function roundMoney(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

export function roundPercent(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

export function formatCurrency(value: number): string {
  const rounded = roundMoney(value);
  const isWhole = Math.abs(rounded - Math.trunc(rounded)) < 0.005;
  const formatted = new Intl.NumberFormat('ru-RU', {
    minimumFractionDigits: isWhole ? 0 : 2,
    maximumFractionDigits: isWhole ? 0 : 2,
  }).format(rounded);
  return `${formatted} ₽`;
}

export function formatPercent(value: number): string {
  const rounded = roundPercent(value);
  const formatted = new Intl.NumberFormat('ru-RU', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(rounded);
  return `${formatted}%`;
}

export function formatDateRu(isoDate: string): string {
  const parts = isoDate.split('-');
  if (parts.length !== 3) {
    return isoDate;
  }
  return `${parts[2]}.${parts[1]}.${parts[0]}`;
}

function compareTimelineEvents(a: TimelineEvent, b: TimelineEvent): number {
  const dateDiff = a.date.localeCompare(b.date);
  if (dateDiff !== 0) {
    return dateDiff;
  }
  // При одинаковой дате поступления всегда приходуются раньше продаж
  const kindOrderA = a.kind === 'purchase' ? 0 : 1;
  const kindOrderB = b.kind === 'purchase' ? 0 : 1;
  if (kindOrderA !== kindOrderB) {
    return kindOrderA - kindOrderB;
  }
  if (a.createdAt !== b.createdAt) {
    return a.createdAt - b.createdAt;
  }
  return a.originalIndex - b.originalIndex;
}

export function getAvailableStockByProduct(
  purchases: PurchaseBatch[],
  sales: SaleRecord[],
  asOfDate?: string
): Record<string, number> {
  const effectiveDateTo = asOfDate ?? '9999-12-31';
  const result = calculateAnalytics(purchases, sales, {
    dateFrom: '0000-01-01',
    dateTo: effectiveDateTo,
    marketplace: 'ALL',
  });
  const map: Record<string, number> = {};
  for (const item of result.inventoryByProduct) {
    map[item.productId] = item.totalQuantity;
  }
  return map;
}

export function calculateAnalytics(
  purchases: PurchaseBatch[],
  sales: SaleRecord[],
  filters: AnalyticsFilters
): AnalyticsResult {
  const dateFrom = filters.dateFrom.trim();
  const dateTo = filters.dateTo.trim();

  // В FIFO-расчёт всегда входят все операции с начала истории до dateTo включительно,
  // независимо от фильтра площадки и dateFrom, чтобы партионный учёт склада был достоверным.
  const purchasesUpToDate = purchases.filter(
    (p) => !dateTo || p.date <= dateTo
  );
  const salesUpToDate = sales.filter((s) => !dateTo || s.date <= dateTo);

  const timeline: TimelineEvent[] = [
    ...purchasesUpToDate.map((data, originalIndex): TimelineEvent => ({
      kind: 'purchase',
      date: data.date,
      createdAt: data.createdAt,
      originalIndex,
      data,
    })),
    ...salesUpToDate.map((data, originalIndex): TimelineEvent => ({
      kind: 'sale',
      date: data.date,
      createdAt: data.createdAt,
      originalIndex,
      data,
    })),
  ];

  timeline.sort(compareTimelineEvents);

  const queuesByProduct = new Map<string, MutableBatch[]>();
  const productNames = new Map<string, string>();
  const allCalculatedSalesToDate: CalculatedSale[] = [];
  const warnings: EngineWarning[] = [];

  for (const p of purchases) {
    productNames.set(p.productId, p.productName);
  }
  for (const s of sales) {
    if (!productNames.has(s.productId)) {
      productNames.set(s.productId, s.productName);
    }
  }

  for (const event of timeline) {
    if (event.kind === 'purchase') {
      const p = event.data;
      productNames.set(p.productId, p.productName);
      const queue = queuesByProduct.get(p.productId) ?? [];
      queue.push({
        batchId: p.id,
        date: p.date,
        productId: p.productId,
        productName: p.productName,
        initialQuantity: p.quantity,
        remainingQuantity: p.quantity,
        unitCost: p.unitCost,
      });
      queuesByProduct.set(p.productId, queue);
      continue;
    }

    const s = event.data;
    productNames.set(s.productId, s.productName);
    const queue = queuesByProduct.get(s.productId) ?? [];
    let qtyToAllocate = s.quantity;
    const allocations: FifoAllocation[] = [];

    for (const batch of queue) {
      if (qtyToAllocate <= 0) {
        break;
      }
      if (batch.remainingQuantity <= 0) {
        continue;
      }
      const taken = Math.min(batch.remainingQuantity, qtyToAllocate);
      batch.remainingQuantity -= taken;
      qtyToAllocate -= taken;
      allocations.push({
        batchId: batch.batchId,
        batchDate: batch.date,
        quantity: taken,
        unitCost: batch.unitCost,
        totalCost: roundMoney(taken * batch.unitCost),
      });
    }

    const shortfallQty = qtyToAllocate;
    const hasShortfall = shortfallQty > 0;
    const allocatedQty = s.quantity - shortfallQty;

    if (hasShortfall) {
      warnings.push({
        id: `warn-${s.id}`,
        type: 'SHORTFALL',
        saleId: s.id,
        date: s.date,
        productId: s.productId,
        productName: s.productName,
        marketplace: s.marketplace,
        requestedQty: s.quantity,
        allocatedQty,
        shortfallQty,
        message: `Дефицит на складе по «${s.productName}» (${formatDateRu(s.date)}, ${s.marketplace}): продано ${s.quantity} шт., доступно ${allocatedQty} шт., нехватка ${shortfallQty} шт. Себестоимость рассчитана только по доступным партиям.`,
      });
    }

    const revenue = roundMoney(s.quantity * s.unitPrice);
    const cogs = roundMoney(
      allocations.reduce((sum, item) => sum + item.totalCost, 0)
    );
    const totalExpenses = roundMoney(s.commission + s.logistics + s.ads);
    const netProfit = roundMoney(revenue - cogs - totalExpenses);
    const marginPct = revenue > 0 ? roundPercent((netProfit / revenue) * 100) : 0;

    allCalculatedSalesToDate.push({
      ...s,
      revenue,
      cogs,
      totalExpenses,
      netProfit,
      marginPct,
      allocations,
      shortfallQty,
      hasShortfall,
    });
  }

  // Остатки склада на дату dateTo
  const inventoryByProduct: ProductInventory[] = [];
  const inventoryMap = new Map<string, ProductInventory>();

  const allProductIds = Array.from(productNames.keys()).sort((a, b) =>
    (productNames.get(a) ?? a).localeCompare(productNames.get(b) ?? b, 'ru')
  );

  for (const productId of allProductIds) {
    const queue = queuesByProduct.get(productId) ?? [];
    const remainingBatches: RemainingBatch[] = queue
      .filter((b) => b.remainingQuantity > 0)
      .map((b) => ({
        batchId: b.batchId,
        date: b.date,
        productId: b.productId,
        productName: b.productName,
        initialQuantity: b.initialQuantity,
        remainingQuantity: b.remainingQuantity,
        unitCost: b.unitCost,
        remainingValue: roundMoney(b.remainingQuantity * b.unitCost),
      }));

    const totalQuantity = remainingBatches.reduce(
      (sum, b) => sum + b.remainingQuantity,
      0
    );
    const totalValue = roundMoney(
      remainingBatches.reduce((sum, b) => sum + b.remainingValue, 0)
    );
    const averageUnitCost =
      totalQuantity > 0 ? roundMoney(totalValue / totalQuantity) : 0;

    const inv: ProductInventory = {
      productId,
      productName: productNames.get(productId) ?? productId,
      totalQuantity,
      totalValue,
      averageUnitCost,
      batches: remainingBatches,
    };

    inventoryByProduct.push(inv);
    inventoryMap.set(productId, inv);
  }

  const inventoryQty = inventoryByProduct.reduce(
    (sum, item) => sum + item.totalQuantity,
    0
  );
  const inventoryValue = roundMoney(
    inventoryByProduct.reduce((sum, item) => sum + item.totalValue, 0)
  );

  // Финансовые метрики фильтруются строго по [dateFrom, dateTo] и выбранной площадке
  const calculatedSales = allCalculatedSalesToDate.filter((s) => {
    if (dateFrom && s.date < dateFrom) {
      return false;
    }
    if (dateTo && s.date > dateTo) {
      return false;
    }
    if (filters.marketplace !== 'ALL' && s.marketplace !== filters.marketplace) {
      return false;
    }
    return true;
  });

  const filteredPurchases = [...purchasesUpToDate]
    .filter((p) => !dateFrom || p.date >= dateFrom)
    .sort((a, b) => {
      const diff = a.date.localeCompare(b.date);
      return diff !== 0 ? diff : a.createdAt - b.createdAt;
    });

  // Сводные KPI
  const revenue = roundMoney(
    calculatedSales.reduce((sum, s) => sum + s.revenue, 0)
  );
  const cogs = roundMoney(calculatedSales.reduce((sum, s) => sum + s.cogs, 0));
  const commission = roundMoney(
    calculatedSales.reduce((sum, s) => sum + s.commission, 0)
  );
  const logistics = roundMoney(
    calculatedSales.reduce((sum, s) => sum + s.logistics, 0)
  );
  const ads = roundMoney(calculatedSales.reduce((sum, s) => sum + s.ads, 0));
  const totalExpenses = roundMoney(commission + logistics + ads);
  const netProfit = roundMoney(revenue - cogs - totalExpenses);
  const marginPct = revenue > 0 ? roundPercent((netProfit / revenue) * 100) : 0;
  const cogsPct = revenue > 0 ? roundPercent((cogs / revenue) * 100) : 0;
  const expensesPct =
    revenue > 0 ? roundPercent((totalExpenses / revenue) * 100) : 0;
  const totalSoldQty = calculatedSales.reduce((sum, s) => sum + s.quantity, 0);

  const summaryKpis: SummaryKpis = {
    revenue,
    cogs,
    cogsPct,
    totalExpenses,
    commission,
    logistics,
    ads,
    expensesPct,
    netProfit,
    marginPct,
    totalSoldQty,
    salesCount: calculatedSales.length,
    inventoryQty,
    inventoryValue,
  };

  // Срез по товарам
  const byProductMap = new Map<string, ProductPerformanceRow>();
  for (const productId of allProductIds) {
    const inv = inventoryMap.get(productId);
    byProductMap.set(productId, {
      productId,
      productName: productNames.get(productId) ?? productId,
      soldQty: 0,
      revenue: 0,
      cogs: 0,
      expenses: 0,
      netProfit: 0,
      marginPct: 0,
      remainingQty: inv?.totalQuantity ?? 0,
      remainingValue: inv?.totalValue ?? 0,
    });
  }

  for (const s of calculatedSales) {
    const row = byProductMap.get(s.productId);
    if (!row) {
      continue;
    }
    row.soldQty += s.quantity;
    row.revenue = roundMoney(row.revenue + s.revenue);
    row.cogs = roundMoney(row.cogs + s.cogs);
    row.expenses = roundMoney(row.expenses + s.totalExpenses);
    row.netProfit = roundMoney(row.netProfit + s.netProfit);
    row.marginPct =
      row.revenue > 0 ? roundPercent((row.netProfit / row.revenue) * 100) : 0;
  }

  const byProduct = Array.from(byProductMap.values()).filter(
    (row) => row.soldQty > 0 || row.remainingQty > 0
  );

  // Срез по площадкам
  const marketplaces: Marketplace[] = ['Ozon', 'WB'];
  const byMarketplace: MarketplacePerformanceRow[] = marketplaces
    .filter(
      (mp) => filters.marketplace === 'ALL' || filters.marketplace === mp
    )
    .map((mp) => {
      const mpSales = calculatedSales.filter((s) => s.marketplace === mp);
      const mpRevenue = roundMoney(
        mpSales.reduce((sum, s) => sum + s.revenue, 0)
      );
      const mpCogs = roundMoney(mpSales.reduce((sum, s) => sum + s.cogs, 0));
      const mpCommission = roundMoney(
        mpSales.reduce((sum, s) => sum + s.commission, 0)
      );
      const mpLogistics = roundMoney(
        mpSales.reduce((sum, s) => sum + s.logistics, 0)
      );
      const mpAds = roundMoney(mpSales.reduce((sum, s) => sum + s.ads, 0));
      const mpExpenses = roundMoney(mpCommission + mpLogistics + mpAds);
      const mpProfit = roundMoney(mpRevenue - mpCogs - mpExpenses);
      const mpMargin =
        mpRevenue > 0 ? roundPercent((mpProfit / mpRevenue) * 100) : 0;

      return {
        marketplace: mp,
        soldQty: mpSales.reduce((sum, s) => sum + s.quantity, 0),
        salesCount: mpSales.length,
        revenue: mpRevenue,
        cogs: mpCogs,
        expenses: mpExpenses,
        commission: mpCommission,
        logistics: mpLogistics,
        ads: mpAds,
        netProfit: mpProfit,
        marginPct: mpMargin,
      };
    });

  // Срез по товарам × площадкам
  const pmMap = new Map<string, ProductMarketplaceRow>();
  for (const s of calculatedSales) {
    const key = `${s.productId}__${s.marketplace}`;
    const inv = inventoryMap.get(s.productId);
    const existing = pmMap.get(key) ?? {
      key,
      productId: s.productId,
      productName: s.productName,
      marketplace: s.marketplace,
      soldQty: 0,
      revenue: 0,
      cogs: 0,
      expenses: 0,
      netProfit: 0,
      marginPct: 0,
      remainingQty: inv?.totalQuantity ?? 0,
      remainingValue: inv?.totalValue ?? 0,
    };

    existing.soldQty += s.quantity;
    existing.revenue = roundMoney(existing.revenue + s.revenue);
    existing.cogs = roundMoney(existing.cogs + s.cogs);
    existing.expenses = roundMoney(existing.expenses + s.totalExpenses);
    existing.netProfit = roundMoney(existing.netProfit + s.netProfit);
    existing.marginPct =
      existing.revenue > 0
        ? roundPercent((existing.netProfit / existing.revenue) * 100)
        : 0;

    pmMap.set(key, existing);
  }

  const byProductMarketplace = Array.from(pmMap.values()).sort((a, b) => {
    const nameDiff = a.productName.localeCompare(b.productName, 'ru');
    if (nameDiff !== 0) {
      return nameDiff;
    }
    return a.marketplace.localeCompare(b.marketplace);
  });

  // Структура расходов
  const expenseBreakdown: ExpenseBreakdownItem[] = [
    {
      key: 'commission',
      name: 'Комиссия',
      amount: commission,
      sharePct:
        totalExpenses > 0 ? roundPercent((commission / totalExpenses) * 100) : 0,
      color: '#3b82f6',
    },
    {
      key: 'ads',
      name: 'Реклама',
      amount: ads,
      sharePct:
        totalExpenses > 0 ? roundPercent((ads / totalExpenses) * 100) : 0,
      color: '#f59e0b',
    },
    {
      key: 'logistics',
      name: 'Логистика',
      amount: logistics,
      sharePct:
        totalExpenses > 0 ? roundPercent((logistics / totalExpenses) * 100) : 0,
      color: '#8b5cf6',
    },
  ];

  return {
    summaryKpis,
    calculatedSales,
    allCalculatedSalesToDate,
    purchases: filteredPurchases,
    inventoryByProduct,
    byProduct,
    byMarketplace,
    byProductMarketplace,
    expenseBreakdown,
    warnings,
  };
}