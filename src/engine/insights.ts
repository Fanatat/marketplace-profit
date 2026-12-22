// «Коротко за период» — ответы на утренние вопросы собственника простыми словами.
import { formatCurrency, formatPercent } from './fifoEngine';
import type { AnalyticsResult } from './types';

export function buildInsights(a: AnalyticsResult): string[] {
  const k = a.summaryKpis;
  const out: string[] = [];

  if (k.salesCount === 0) {
    out.push('За выбранный период продаж нет.');
  } else {
    out.push(
      `Заработали ${formatCurrency(k.netProfit)} чистыми с выручки ${formatCurrency(k.revenue)} — маржа ${formatPercent(k.marginPct)}.`
    );

    const sold = a.byProduct.filter((p) => p.soldQty > 0).sort((x, y) => y.netProfit - x.netProfit);
    if (sold.length > 0) {
      const best = sold[0];
      let line = `Больше всего прибыли принёс ${best.productName}: ${formatCurrency(best.netProfit)} (маржа ${formatPercent(best.marginPct)}).`;
      if (sold.length > 1) {
        const byMargin = [...sold].sort((x, y) => y.marginPct - x.marginPct);
        const top = byMargin[0];
        const low = byMargin[byMargin.length - 1];
        if (top.productId !== best.productId) {
          line += ` Самая высокая маржа — у ${top.productName}: ${formatPercent(top.marginPct)}.`;
        } else if (low.productId !== best.productId) {
          line += ` Самая низкая маржа — у ${low.productName}: ${formatPercent(low.marginPct)}.`;
        }
      }
      out.push(line);
    }

    const topExpense = [...a.expenseBreakdown].sort((x, y) => y.amount - x.amount)[0];
    const mpByLoad = a.byMarketplace
      .filter((m) => m.revenue > 0)
      .map((m) => ({ ...m, load: (m.expenses / m.revenue) * 100 }))
      .sort((x, y) => y.load - x.load);
    if (topExpense && topExpense.amount > 0) {
      let line = `Главная статья расходов — ${topExpense.name.toLowerCase()}: ${formatCurrency(topExpense.amount)} (${formatPercent(topExpense.sharePct)} всех расходов).`;
      if (mpByLoad.length > 1) {
        const m = mpByLoad[0];
        line += ` Дороже обходится ${m.marketplace}: расходы площадки — ${formatPercent(m.load)} её выручки.`;
      }
      out.push(line);
    }
  }

  if (k.inventoryQty > 0) {
    const biggest = [...a.inventoryByProduct].sort((x, y) => y.totalValue - x.totalValue)[0];
    out.push(
      `В остатках ${formatCurrency(k.inventoryValue)} (${k.inventoryQty} шт.), больше всего — ${biggest.productName} на ${formatCurrency(biggest.totalValue)}.`
    );
  } else {
    out.push('Товарных остатков на конец периода нет.');
  }

  if (a.warnings.length > 0) {
    out.push(
      `Внимание: ${a.warnings.length} продаж(и) больше остатка на складе — себестоимость по ним неполная, прибыль завышена.`
    );
  }
  return out;
}
