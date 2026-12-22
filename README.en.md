<p align="right"><a href="README.md">Русский</a></p>

# Marketplace profit by purchase batch

The same product is bought at different prices and sold on Ozon and Wildberries with different costs. An average purchase price distorts the profit. Here, the cost of each sale comes from the batches the items were taken from (FIFO).

**[Open the prototype](https://fanatat.github.io/marketplace-profit/)** (in Russian)

[![Overview with profit, revenue, cost of goods and expenses](docs/overview.jpg)](https://fanatat.github.io/marketplace-profit/)

## What to check in a minute

1. **Where a figure comes from.** Click the profit or any other card to see its formula and operations.
2. **How profit changes.** Add a purchase or a sale, and the figures update at once.
3. **A backdated change.** Delete the first purchase in the journal: the cost of later sales is recalculated. Selling more than you have in stock triggers a warning.

This is a demo, so change anything you like. Changes stay in your browser, and the «Сбросить» (Reset) button restores the original set.

## Inside

- [Batch calculation](src/engine/fifoEngine.ts) and [tests](tests/fifoEngine.test.ts) that check it against the SQL report.
- [Database schema](sql/schema.sql) and [reporting queries](sql/reporting_queries.sql).
- [Architecture](docs/ARCHITECTURE.md) of the full system, including imports from Ozon and Wildberries (in Russian).

This is a prototype: there is no server, no marketplace import and no returns in the interface yet.

```sh
npm ci
npm run dev
npm test
```

React · TypeScript · SQLite. Built for a test assignment, with code written by AI agents.
