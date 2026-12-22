export type Marketplace = 'Ozon' | 'WB';

export type MarketplaceFilter = 'ALL' | Marketplace;

export interface Product {
  id: string;
  name: string;
  sku: string;
}

export interface MarketplaceMeta {
  id: Marketplace;
  name: string;
  badgeClass: string;
  accentColor: string;
}

export interface PurchaseBatch {
  id: string;
  date: string; // ISO YYYY-MM-DD
  productId: string;
  productName: string;
  quantity: number;
  unitCost: number;
  createdAt: number;
}

export interface SaleRecord {
  id: string;
  date: string; // ISO YYYY-MM-DD
  marketplace: Marketplace;
  productId: string;
  productName: string;
  quantity: number;
  unitPrice: number;
  commission: number;
  logistics: number;
  ads: number;
  createdAt: number;
}

export interface FifoAllocation {
  batchId: string;
  batchDate: string;
  quantity: number;
  unitCost: number;
  totalCost: number;
}

export interface CalculatedSale extends SaleRecord {
  revenue: number;
  cogs: number;
  totalExpenses: number;
  netProfit: number;
  marginPct: number;
  allocations: FifoAllocation[];
  shortfallQty: number;
  hasShortfall: boolean;
}

export interface RemainingBatch {
  batchId: string;
  date: string;
  productId: string;
  productName: string;
  initialQuantity: number;
  remainingQuantity: number;
  unitCost: number;
  remainingValue: number;
}

export interface ProductInventory {
  productId: string;
  productName: string;
  totalQuantity: number;
  totalValue: number;
  averageUnitCost: number;
  batches: RemainingBatch[];
}

export interface AnalyticsFilters {
  dateFrom: string;
  dateTo: string;
  marketplace: MarketplaceFilter;
}

export interface SummaryKpis {
  revenue: number;
  cogs: number;
  cogsPct: number;
  totalExpenses: number;
  commission: number;
  logistics: number;
  ads: number;
  expensesPct: number;
  netProfit: number;
  marginPct: number;
  totalSoldQty: number;
  salesCount: number;
  inventoryQty: number;
  inventoryValue: number;
}

export interface ProductPerformanceRow {
  productId: string;
  productName: string;
  soldQty: number;
  revenue: number;
  cogs: number;
  expenses: number;
  netProfit: number;
  marginPct: number;
  remainingQty: number;
  remainingValue: number;
}

export interface MarketplacePerformanceRow {
  marketplace: Marketplace;
  soldQty: number;
  salesCount: number;
  revenue: number;
  cogs: number;
  expenses: number;
  commission: number;
  logistics: number;
  ads: number;
  netProfit: number;
  marginPct: number;
}

export interface ProductMarketplaceRow {
  key: string;
  productId: string;
  productName: string;
  marketplace: Marketplace;
  soldQty: number;
  revenue: number;
  cogs: number;
  expenses: number;
  netProfit: number;
  marginPct: number;
  remainingQty: number;
  remainingValue: number;
}

export interface ExpenseBreakdownItem {
  key: 'commission' | 'logistics' | 'ads';
  name: string;
  amount: number;
  sharePct: number;
  color: string;
}

export interface EngineWarning {
  id: string;
  type: 'SHORTFALL';
  saleId: string;
  date: string;
  productId: string;
  productName: string;
  marketplace: Marketplace;
  requestedQty: number;
  allocatedQty: number;
  shortfallQty: number;
  message: string;
}

export interface AnalyticsResult {
  summaryKpis: SummaryKpis;
  calculatedSales: CalculatedSale[];
  allCalculatedSalesToDate: CalculatedSale[];
  purchases: PurchaseBatch[];
  inventoryByProduct: ProductInventory[];
  byProduct: ProductPerformanceRow[];
  byMarketplace: MarketplacePerformanceRow[];
  byProductMarketplace: ProductMarketplaceRow[];
  expenseBreakdown: ExpenseBreakdownItem[];
  warnings: EngineWarning[];
}