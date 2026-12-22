import type {
  AnalyticsFilters,
  Marketplace,
  MarketplaceMeta,
  Product,
  PurchaseBatch,
  SaleRecord,
} from './types';

export const INITIAL_PRODUCTS: Product[] = [
  { id: 'prod-a', name: 'Товар А', sku: 'EXP-A' },
  { id: 'prod-b', name: 'Товар Б', sku: 'EXP-B' },
];

export const MARKETPLACE_META: Record<Marketplace, MarketplaceMeta> = {
  Ozon: {
    id: 'Ozon',
    name: 'Ozon',
    badgeClass: 'bg-blue-50 text-blue-700 border border-blue-200',
    accentColor: '#2563eb',
  },
  WB: {
    id: 'WB',
    name: 'WB',
    badgeClass: 'bg-purple-50 text-purple-700 border border-purple-200',
    accentColor: '#7c3aed',
  },
};

export const INITIAL_PURCHASES: PurchaseBatch[] = [
  {
    id: 'p-1',
    date: '2026-12-01',
    productId: 'prod-a',
    productName: 'Товар А',
    quantity: 1,
    unitCost: 800,
    createdAt: 1,
  },
  {
    id: 'p-2',
    date: '2026-12-03',
    productId: 'prod-a',
    productName: 'Товар А',
    quantity: 3,
    unitCost: 1000,
    createdAt: 2,
  },
  {
    id: 'p-3',
    date: '2026-12-04',
    productId: 'prod-b',
    productName: 'Товар Б',
    quantity: 5,
    unitCost: 600,
    createdAt: 3,
  },
];

export const INITIAL_SALES: SaleRecord[] = [
  {
    id: 's-1',
    date: '2026-12-05',
    marketplace: 'Ozon',
    productId: 'prod-a',
    productName: 'Товар А',
    quantity: 2,
    unitPrice: 1500,
    commission: 300,
    logistics: 100,
    ads: 150,
    createdAt: 4,
  },
  {
    id: 's-2',
    date: '2026-12-06',
    marketplace: 'WB',
    productId: 'prod-a',
    productName: 'Товар А',
    quantity: 1,
    unitPrice: 1500,
    commission: 150,
    logistics: 50,
    ads: 100,
    createdAt: 5,
  },
  {
    id: 's-3',
    date: '2026-12-07',
    marketplace: 'Ozon',
    productId: 'prod-b',
    productName: 'Товар Б',
    quantity: 2,
    unitPrice: 1200,
    commission: 240,
    logistics: 120,
    ads: 80,
    createdAt: 6,
  },
];

export const DEFAULT_FILTERS: AnalyticsFilters = {
  dateFrom: '2026-12-01',
  dateTo: '2026-12-07',
  marketplace: 'ALL',
};