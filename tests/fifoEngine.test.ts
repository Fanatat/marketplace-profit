import fs from 'node:fs';
import path from 'node:path';
import initSqlJs from 'sql.js';
import { describe, expect, it } from 'vitest';
import { calculateAnalytics } from '../src/engine/fifoEngine';
import { runSqlReport } from '../src/engine/sqlReport';
import {
  DEFAULT_FILTERS,
  INITIAL_PURCHASES,
  INITIAL_SALES,
} from '../src/engine/seedData';
import type { PurchaseBatch, SaleRecord } from '../src/engine/types';

const schemaSql = fs.readFileSync(path.resolve(__dirname, '../sql/schema.sql'), 'utf-8');
const reportingSql = fs.readFileSync(path.resolve(__dirname, '../sql/reporting_queries.sql'), 'utf-8');

describe('FIFO Engine & SQL Reporting Verification', () => {
  it('1. Полностью сходится с контрольным оракулом математики до копейки', () => {
    const result = calculateAnalytics(
      INITIAL_PURCHASES,
      INITIAL_SALES,
      DEFAULT_FILTERS
    );

    expect(result.warnings).toHaveLength(0);

    // Итоговые KPI
    expect(result.summaryKpis.revenue).toBe(6900);
    expect(result.summaryKpis.cogs).toBe(4000);
    expect(result.summaryKpis.totalExpenses).toBe(1290);
    expect(result.summaryKpis.commission).toBe(690);
    expect(result.summaryKpis.logistics).toBe(270);
    expect(result.summaryKpis.ads).toBe(330);
    expect(result.summaryKpis.netProfit).toBe(1610);
    expect(result.summaryKpis.marginPct).toBe(23.33);
    expect(result.summaryKpis.inventoryQty).toBe(4);
    expect(result.summaryKpis.inventoryValue).toBe(2800);

    // Построчная сверка продаж
    const [sale1, sale2, sale3] = result.calculatedSales;
    expect(sale1).toMatchObject({
      date: '2026-12-05',
      marketplace: 'Ozon',
      productName: 'Товар А',
      revenue: 3000,
      cogs: 1800,
      totalExpenses: 550,
      netProfit: 650,
      marginPct: 21.67,
    });
    expect(sale2).toMatchObject({
      date: '2026-12-06',
      marketplace: 'WB',
      productName: 'Товар А',
      revenue: 1500,
      cogs: 1000,
      totalExpenses: 300,
      netProfit: 200,
      marginPct: 13.33,
    });
    expect(sale3).toMatchObject({
      date: '2026-12-07',
      marketplace: 'Ozon',
      productName: 'Товар Б',
      revenue: 2400,
      cogs: 1200,
      totalExpenses: 440,
      netProfit: 760,
      marginPct: 31.67,
    });

    // Сверка остатков по товарам
    const invA = result.inventoryByProduct.find((i) => i.productId === 'prod-a');
    const invB = result.inventoryByProduct.find((i) => i.productId === 'prod-b');
    expect(invA).toMatchObject({ totalQuantity: 1, totalValue: 1000 });
    expect(invB).toMatchObject({ totalQuantity: 3, totalValue: 1800 });
  });

  it('2. Корректно раскладывает FIFO-аллокации продажи Товара А от 2026-12-05 (1×800 + 1×1000)', () => {
    const result = calculateAnalytics(
      INITIAL_PURCHASES,
      INITIAL_SALES,
      DEFAULT_FILTERS
    );

    const saleDec05 = result.calculatedSales.find((s) => s.id === 's-1');
    expect(saleDec05).toBeDefined();
    expect(saleDec05?.allocations).toEqual([
      {
        batchId: 'p-1',
        batchDate: '2026-12-01',
        quantity: 1,
        unitCost: 800,
        totalCost: 800,
      },
      {
        batchId: 'p-2',
        batchDate: '2026-12-03',
        quantity: 1,
        unitCost: 1000,
        totalCost: 1000,
      },
    ]);
  });

  it('3. Пересчитывает FIFO и остатки при добавлении нового поступления и новой продажи', () => {
    const purchases: PurchaseBatch[] = [
      ...INITIAL_PURCHASES,
      {
        id: 'p-4',
        date: '2026-12-08',
        productId: 'prod-a',
        productName: 'Товар А',
        quantity: 2,
        unitCost: 1100,
        createdAt: 7,
      },
    ];

    const sales: SaleRecord[] = [
      ...INITIAL_SALES,
      {
        id: 's-4',
        date: '2026-12-09',
        marketplace: 'WB',
        productId: 'prod-a',
        productName: 'Товар А',
        quantity: 2,
        unitPrice: 1600,
        commission: 320,
        logistics: 100,
        ads: 80,
        createdAt: 8,
      },
    ];

    const result = calculateAnalytics(purchases, sales, {
      dateFrom: '2026-12-01',
      dateTo: '2026-12-09',
      marketplace: 'ALL',
    });

    const newSale = result.calculatedSales.find((s) => s.id === 's-4');
    expect(newSale?.allocations).toEqual([
      {
        batchId: 'p-2',
        batchDate: '2026-12-03',
        quantity: 1,
        unitCost: 1000,
        totalCost: 1000,
      },
      {
        batchId: 'p-4',
        batchDate: '2026-12-08',
        quantity: 1,
        unitCost: 1100,
        totalCost: 1100,
      },
    ]);
    expect(newSale?.cogs).toBe(2100);
    expect(newSale?.revenue).toBe(3200);
    expect(newSale?.totalExpenses).toBe(500);
    expect(newSale?.netProfit).toBe(600);

    const invA = result.inventoryByProduct.find((i) => i.productId === 'prod-a');
    expect(invA?.totalQuantity).toBe(1);
    expect(invA?.totalValue).toBe(1100);
    expect(result.summaryKpis.inventoryQty).toBe(4);
    expect(result.summaryKpis.inventoryValue).toBe(2900);
  });

  it('4. Фильтрация по периоду (2026-12-06..2026-12-07) сохраняет историю FIFO-списаний до dateFrom', () => {
    const result = calculateAnalytics(INITIAL_PURCHASES, INITIAL_SALES, {
      dateFrom: '2026-12-06',
      dateTo: '2026-12-07',
      marketplace: 'ALL',
    });

    // В отчёт попадают только продажи 06.12 и 07.12
    expect(result.calculatedSales).toHaveLength(2);
    expect(result.summaryKpis.revenue).toBe(3900); // 1500 + 2400
    // Продажа Товара А от 06.12 обязана списаться по 1000 ₽ (партия 01.12 по 800 ₽ уже продана 05.12)
    expect(result.summaryKpis.cogs).toBe(2200); // 1000 + 1200
    expect(result.summaryKpis.totalExpenses).toBe(740); // 300 + 440
    expect(result.summaryKpis.netProfit).toBe(960); // 200 + 760
    expect(result.summaryKpis.marginPct).toBe(24.62);

    // Остатки на дату dateTo (2026-12-07)
    expect(result.summaryKpis.inventoryQty).toBe(4);
    expect(result.summaryKpis.inventoryValue).toBe(2800);
  });

  it('5. Граничные случаи: операция задним числом и продажа сверх доступного остатка', () => {
    // 5a. Поступление задним числом (2026-12-02 по 700 ₽) должно встать раньше партии 03.12
    const backdatedPurchases: PurchaseBatch[] = [
      ...INITIAL_PURCHASES,
      {
        id: 'p-backdated',
        date: '2026-12-02',
        productId: 'prod-a',
        productName: 'Товар А',
        quantity: 1,
        unitCost: 700,
        createdAt: 99,
      },
    ];

    const backdatedResult = calculateAnalytics(
      backdatedPurchases,
      INITIAL_SALES,
      DEFAULT_FILTERS
    );
    const saleDec05 = backdatedResult.calculatedSales.find((s) => s.id === 's-1');
    expect(saleDec05?.cogs).toBe(1500); // 1×800 (01.12) + 1×700 (02.12)
    expect(saleDec05?.netProfit).toBe(950);

    // 5b. Продажа сверх остатка (доступна 1 шт Товара А, продаём 5 шт) — без падения, с предупреждением
    const oversellSales: SaleRecord[] = [
      ...INITIAL_SALES,
      {
        id: 's-oversell',
        date: '2026-12-07',
        marketplace: 'Ozon',
        productId: 'prod-a',
        productName: 'Товар А',
        quantity: 5,
        unitPrice: 1500,
        commission: 500,
        logistics: 200,
        ads: 100,
        createdAt: 100,
      },
    ];

    const oversellResult = calculateAnalytics(
      INITIAL_PURCHASES,
      oversellSales,
      DEFAULT_FILTERS
    );

    const deficitSale = oversellResult.calculatedSales.find(
      (s) => s.id === 's-oversell'
    );
    expect(deficitSale?.hasShortfall).toBe(true);
    expect(deficitSale?.shortfallQty).toBe(4);
    expect(deficitSale?.cogs).toBe(1000); // Списана только 1 доступная единица
    expect(oversellResult.warnings.length).toBeGreaterThan(0);
    expect(oversellResult.warnings[0]?.shortfallQty).toBe(4);

    const invA = oversellResult.inventoryByProduct.find(
      (i) => i.productId === 'prod-a'
    );
    expect(invA?.totalQuantity).toBe(0);
  });

  it('6. SQL-отчёт (sql/reporting_queries.sql на sql/schema.sql) сходится с движком до копейки', async () => {
    const SQL = await initSqlJs();
    const engine = calculateAnalytics(INITIAL_PURCHASES, INITIAL_SALES, DEFAULT_FILTERS);
    const report = runSqlReport(SQL, schemaSql, reportingSql, INITIAL_PURCHASES, INITIAL_SALES, DEFAULT_FILTERS);

    expect(report.totals).toEqual({
      revenue: 6900,
      cogs: 4000,
      expenses: 1290,
      profit: 1610,
      inventoryQty: 4,
      inventoryValue: 2800,
    });
    expect(report.totals.profit).toBe(engine.summaryKpis.netProfit);
    expect(report.totals.inventoryValue).toBe(engine.summaryKpis.inventoryValue);

    // Строка «Товар А × Ozon» — та самая продажа 05.12 со списанием 800 + 1000
    const aOzon = report.pnl.find((r) => r.sku === 'prod-a' && r.marketplace === 'ozon');
    expect(aOzon).toMatchObject({ revenue: 3000, cogs_fifo: 1800, total_expenses: 550, profit: 650 });
    expect(report.reconciliation).toEqual([]);
  });

  it('7. SQL и движок совпадают на изменённых данных, с фильтром периода и площадки; сверка ловит продажу сверх остатка', async () => {
    const SQL = await initSqlJs();
    const purchases: PurchaseBatch[] = [
      ...INITIAL_PURCHASES,
      { id: 'p-4', date: '2026-12-08', productId: 'prod-a', productName: 'Товар А', quantity: 2, unitCost: 1100, createdAt: 7 },
    ];
    const sales: SaleRecord[] = [
      ...INITIAL_SALES,
      {
        id: 's-4', date: '2026-12-09', marketplace: 'WB', productId: 'prod-a', productName: 'Товар А',
        quantity: 2, unitPrice: 1600, commission: 320, logistics: 100, ads: 80, createdAt: 8,
      },
    ];

    const cases = [
      { dateFrom: '2026-12-01', dateTo: '2026-12-09', marketplace: 'ALL' as const },
      { dateFrom: '2026-12-06', dateTo: '2026-12-09', marketplace: 'WB' as const },
      { dateFrom: '2026-12-01', dateTo: '2026-12-07', marketplace: 'Ozon' as const },
    ];
    for (const filters of cases) {
      const engine = calculateAnalytics(purchases, sales, filters);
      const report = runSqlReport(SQL, schemaSql, reportingSql, purchases, sales, filters);
      expect(report.totals, JSON.stringify(filters)).toEqual({
        revenue: engine.summaryKpis.revenue,
        cogs: engine.summaryKpis.cogs,
        expenses: engine.summaryKpis.totalExpenses,
        profit: engine.summaryKpis.netProfit,
        inventoryQty: engine.summaryKpis.inventoryQty,
        inventoryValue: engine.summaryKpis.inventoryValue,
      });
    }

    // Продажа 10 шт. Товара Б при остатке 3 шт.: отчёт строится, но сверка показывает проблему
    const oversell: SaleRecord[] = [
      ...sales,
      {
        id: 's-oversell', date: '2026-12-10', marketplace: 'Ozon', productId: 'prod-b', productName: 'Товар Б',
        quantity: 10, unitPrice: 1200, commission: 0, logistics: 0, ads: 0, createdAt: 9,
      },
    ];
    const bad = runSqlReport(SQL, schemaSql, reportingSql, purchases, oversell, {
      dateFrom: '2026-12-01', dateTo: '2026-12-10', marketplace: 'ALL',
    });
    expect(bad.reconciliation).toEqual([
      expect.objectContaining({ issue: 'sale_not_fully_allocated', reference: 's-oversell', expected_qty: 10, actual_qty: 3 }),
    ]);
  });
});
