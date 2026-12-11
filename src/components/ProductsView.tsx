import React, { useMemo, useState } from 'react';
import type {
  AppData,
  Debt,
  Product,
  ProductPeriodKey,
  Purchase,
  Sale,
} from '../types';
import {
  clamp,
  computeAccountingPeriodSummary,
  computePurchaseCosts,
  computeSaleCogsSnapshot,
  computeSaleProfitSummary,
  computeWeightedAverageCost,
  getProductPeriodBounds,
  round2,
} from '../utils/accounting';
import { day, money, parseNumInput, tb } from '../utils/bengali';
import { Ico } from './Icons';
import { VoiceInput } from './VoiceField';

export interface ProductSaveInput {
  id?: string;
  name: string;
  qty: number;
  price: number;
  cost: number;
  costUnknown: boolean;
  lowStockThreshold: number;
  backfillUnknownSales?: boolean;
}

export interface PurchaseSaveInput {
  id?: string;
  productId?: string;
  newProductName?: string;
  qty: number;
  unitCost: number;
  totalCost: number;
  date: string;
  supplier: string;
  sellingPrice?: number;
  paidNow: number;
}

export interface SaleSaveInput {
  id?: string;
  productId: string;
  qty: number;
  unitPrice: number;
  total: number;
  date: string;
  customer: string;
  paidNow: number;
}

interface ProductsViewProps {
  db: AppData;
  onOpenVoice: () => void;
  onToast: (msg: string) => void;
  onConfirmAction: (cfg: {
    title: string;
    message: string;
    confirmLabel: string;
    tone?: 'danger' | 'primary';
    onConfirm: () => Promise<void> | void;
  }) => void;
  onSaveProduct: (input: ProductSaveInput) => Promise<void>;
  onDeleteProduct: (prod: Product) => Promise<void>;
  onSavePurchase: (input: PurchaseSaveInput) => Promise<void>;
  onDeletePurchase: (purchase: Purchase) => void;
  onSaveSale: (input: SaleSaveInput) => Promise<void>;
  onDeleteSale: (sale: Sale) => void;
  onOpenLegacyMigration?: () => void;
  legacyNeedsMigration?: boolean;
}

type ProdSubTab = 'stock' | 'buy' | 'sale' | 'summary';

const PERIOD_CHIPS: Array<[ProductPeriodKey, string]> = [
  ['today', 'আজ'],
  ['week', 'এই সপ্তাহ'],
  ['month', 'এই মাস'],
  ['all', 'সব'],
];

export const ProductsView: React.FC<ProductsViewProps> = ({
  db,
  onOpenVoice,
  onToast,
  onConfirmAction,
  onSaveProduct,
  onDeleteProduct,
  onSavePurchase,
  onDeletePurchase,
  onSaveSale,
  onDeleteSale,
  onOpenLegacyMigration,
  legacyNeedsMigration = false,
}) => {
  const [subTab, setSubTab] = useState<ProdSubTab>('stock');
  const [period, setPeriod] = useState<ProductPeriodKey>('month');
  const [search, setSearch] = useState('');

  // Modal sheet states
  const [prodModal, setProdModal] = useState<{ editing?: Product } | null>(null);
  const [buyModal, setBuyModal] = useState<{
    editing?: Purchase;
    preselectProductId?: string;
  } | null>(null);
  const [saleModal, setSaleModal] = useState<{
    editing?: Sale;
    preselectProductId?: string;
  } | null>(null);

  const bounds = useMemo(() => getProductPeriodBounds(period), [period]);
  const summary = useMemo(
    () => computeAccountingPeriodSummary(db, bounds.from, bounds.to),
    [db, bounds.from, bounds.to],
  );

  const filteredProds = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (db.prods || []).filter((p) => !q || p.name.toLowerCase().includes(q));
  }, [db.prods, search]);

  const filteredPurchases = useMemo(
    () =>
      (db.purchases || [])
        .filter((p) => p.date >= bounds.from && p.date <= bounds.to)
        .slice()
        .reverse(),
    [db.purchases, bounds.from, bounds.to],
  );

  const filteredSales = useMemo(
    () =>
      (db.sales || [])
        .filter((s) => s.date >= bounds.from && s.date <= bounds.to)
        .slice()
        .reverse(),
    [db.sales, bounds.from, bounds.to],
  );

  const lowStockProducts = useMemo(
    () => (db.prods || []).filter((p) => p.qty <= (p.lowStockThreshold ?? 2)),
    [db.prods],
  );

  return (
    <>
      <div className="rw">
        <h2>পণ্য ও স্টক</h2>
        <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
          <button
            type="button"
            className="ib"
            aria-label="ভয়েসে পণ্য যোগ বা বিক্রি করুন"
            onClick={onOpenVoice}
          >
            <Ico name="mic" size={20} />
          </button>
          <button
            type="button"
            className="chip on"
            style={{ minHeight: '44px', fontWeight: 600 }}
            onClick={() => {
              if (subTab === 'buy') setBuyModal({});
              else if (subTab === 'sale') {
                if (!db.prods.length) {
                  onToast('আগে অন্তত একটি পণ্য যোগ করুন');
                  setProdModal({});
                } else {
                  setSaleModal({});
                }
              } else {
                setProdModal({});
              }
            }}
          >
            {subTab === 'buy'
              ? '+ নতুন ক্রয়'
              : subTab === 'sale'
                ? '+ নতুন বিক্রি'
                : '+ নতুন পণ্য'}
          </button>
        </div>
      </div>

      {legacyNeedsMigration && onOpenLegacyMigration && (
        <div
          className="card"
          style={{
            background: '#fff8ef',
            borderColor: '#f5cfa8',
          }}
        >
          <div className="rw">
            <b style={{ fontSize: '15px', color: '#9c4308' }}>
              পুরনো হিসাব নতুন নিয়মে রূপান্তর বাকি
            </b>
            <button
              type="button"
              className="chip on"
              style={{ background: 'var(--o)', borderColor: 'var(--o)', minHeight: '44px' }}
              onClick={onOpenLegacyMigration}
            >
              আপডেট করুন
            </button>
          </div>
          <small className="mu">
            পুরনো পণ্য কেনা ও বিক্রিগুলো নতুন লাভ-ক্ষতি ও স্টক নিয়মে সাজিয়ে নিন।
          </small>
        </div>
      )}

      <div className="tabs" role="tablist" aria-label="পণ্য বিভাগ">
        {(
          [
            ['stock', 'স্টক'],
            ['buy', 'ক্রয়'],
            ['sale', 'বিক্রয়'],
            ['summary', 'সারাংশ'],
          ] as const
        ).map(([k, label]) => (
          <button
            key={k}
            type="button"
            role="tab"
            aria-selected={subTab === k}
            className={subTab === k ? 'on' : ''}
            style={{ minHeight: '44px', fontSize: '14px' }}
            onClick={() => setSubTab(k)}
          >
            {label}
          </button>
        ))}
      </div>

      {subTab !== 'stock' && (
        <div className="chips" role="group" aria-label="সময়ের ফিল্টার">
          {PERIOD_CHIPS.map(([k, label]) => (
            <button
              key={k}
              type="button"
              className={`chip ${period === k ? 'on' : ''}`}
              style={{ minHeight: '44px' }}
              onClick={() => setPeriod(k)}
            >
              {label}
            </button>
          ))}
        </div>
      )}

      {/* TAB 1: STOCK */}
      {subTab === 'stock' && (
        <>
          <div className="grid">
            <div className="st">
              <small>স্টকে আটকে থাকা টাকা</small>
              <b className="gr">{money(summary.stockValue)}</b>
            </div>
            <div className="st">
              <small>মোট পণ্য</small>
              <b>{tb(db.prods.length)}টি</b>
            </div>
          </div>

          {summary.unknownCostProductCount > 0 && (
            <div className="info" style={{ background: '#fff0ea', color: '#9c4308' }}>
              ⚠ {tb(summary.unknownCostProductCount)}টি পণ্যের কেনা দাম অজানা। লাভ সঠিকভাবে হিসাব করতে এডিট করে কেনা দাম দিন।
            </div>
          )}

          {db.prods.length > 0 && (
            <VoiceInput
              aria-label="পণ্য খুঁজুন"
              voiceLabel="পণ্য খুঁজুন"
              placeholder="পণ্যের নাম খুঁজুন…"
              value={search}
              onValueChange={setSearch}
            />
          )}

          <div className="grid">
            <button
              type="button"
              className="btn l"
              style={{ minHeight: '46px', fontSize: '15px', padding: '10px' }}
              onClick={() => setBuyModal({})}
            >
              + নতুন ক্রয়
            </button>
            <button
              type="button"
              className="btn"
              style={{ minHeight: '46px', fontSize: '15px', padding: '10px' }}
              onClick={() => {
                if (!db.prods.length) {
                  onToast('আগে পণ্য যোগ করুন');
                  setProdModal({});
                } else {
                  setSaleModal({});
                }
              }}
            >
              + নতুন বিক্রি
            </button>
          </div>

          {filteredProds.length > 0 ? (
            filteredProds.map((p) => {
              const hasKnownCost = !p.costUnknown && p.cost > 0;
              const isLow = p.qty <= (p.lowStockThreshold ?? 2);
              const stockAmt = hasKnownCost ? round2(p.qty * p.cost) : 0;
              return (
                <div key={p.id} className="card">
                  <div className="rw">
                    <b style={{ fontSize: '18px' }}>{p.name}</b>
                    <span className={`bg ${isLow ? 'lw' : ''}`}>
                      স্টক {tb(p.qty)} পিস
                    </span>
                  </div>
                  <div className="rw" style={{ fontSize: '13.5px' }}>
                    <span className={hasKnownCost ? 'mu' : 'ro'}>
                      গড় কেনা: {hasKnownCost ? money(p.cost) : '⚠ কেনা দাম অজানা'}
                    </span>
                    <span className="gr" style={{ fontWeight: 600 }}>
                      বিক্রি: {p.price > 0 ? money(p.price) : 'দেওয়া নেই'}
                    </span>
                  </div>
                  <small className="mu">
                    স্টক মূল্য: {hasKnownCost ? money(stockAmt) : '⚠ অজানা'}
                    {hasKnownCost && p.price > 0
                      ? ` · প্রতি পিস লাভ: ${money(round2(p.price - p.cost))}`
                      : ''}
                  </small>
                  <div className="grid" style={{ gridTemplateColumns: '1fr 1fr 1fr auto' }}>
                    <button
                      type="button"
                      className="btn"
                      style={{ minHeight: '44px', fontSize: '14px', padding: '8px 6px' }}
                      onClick={() => setSaleModal({ preselectProductId: p.id })}
                    >
                      বিক্রি
                    </button>
                    <button
                      type="button"
                      className="btn l"
                      style={{ minHeight: '44px', fontSize: '14px', padding: '8px 6px' }}
                      onClick={() => setBuyModal({ preselectProductId: p.id })}
                    >
                      কিনুন
                    </button>
                    <button
                      type="button"
                      className="btn l"
                      style={{ minHeight: '44px', fontSize: '14px', padding: '8px 6px' }}
                      onClick={() => setProdModal({ editing: p })}
                    >
                      এডিট
                    </button>
                    <button
                      type="button"
                      className="x"
                      style={{ minWidth: '44px', minHeight: '44px' }}
                      aria-label={`মুছুন ${p.name}`}
                      onClick={() => {
                        const usedPurchases = (db.purchases || []).filter((x) => x.productId === p.id).length;
                        const usedSales = (db.sales || []).filter((x) => x.productId === p.id).length;
                        onConfirmAction({
                          title: `“${p.name}” মুছবেন?`,
                          message:
                            usedPurchases + usedSales > 0
                              ? `এই পণ্যের ${tb(usedPurchases)}টি ক্রয় ও ${tb(usedSales)}টি বিক্রির ইতিহাস আছে। পণ্য মুছলেও পুরনো ক্রয়-বিক্রি রেকর্ড থেকে যাবে।`
                              : 'পণ্যটি স্টক তালিকা থেকে মুছে যাবে।',
                          confirmLabel: 'হ্যাঁ, মুছুন',
                          tone: 'danger',
                          onConfirm: () => onDeleteProduct(p),
                        });
                      }}
                    >
                      ✕
                    </button>
                  </div>
                </div>
              );
            })
          ) : (
            <p className="mu c">
              {db.prods.length
                ? 'এই নামে কোনো পণ্য পাওয়া যায়নি'
                : 'কোনো পণ্য নেই। “+ নতুন পণ্য” বা “+ নতুন ক্রয়” চাপুন।'}
            </p>
          )}
        </>
      )}

      {/* TAB 2: PURCHASES */}
      {subTab === 'buy' && (
        <>
          <div className="st">
            <div className="rw">
              <div>
                <small>{bounds.label} — মোট ক্রয় (স্টক বিনিয়োগ)</small>
                <b>{money(summary.totalPurchasedAmount)}</b>
              </div>
              <span className="bg">খরচে যোগ হয় না</span>
            </div>
          </div>

          <button
            type="button"
            className="btn"
            style={{ minHeight: '46px' }}
            onClick={() => setBuyModal({})}
          >
            + নতুন ক্রয় যোগ করুন
          </button>

          {filteredPurchases.length > 0 ? (
            filteredPurchases.map((pur) => {
              const due = round2(Math.max(0, pur.totalCost - pur.paidNow));
              const badge =
                due <= 0 ? 'নগদ' : pur.paidNow > 0 ? `আংশিক বাকি ${money(due)}` : `বাকি ${money(due)}`;
              return (
                <div key={pur.id} className="card">
                  <div className="rw">
                    <b style={{ fontSize: '17px' }}>{pur.productName}</b>
                    <b>{money(pur.totalCost)}</b>
                  </div>
                  <small className="mu">
                    {tb(pur.date)} · {tb(pur.qty)} পিস × {money(pur.unitCost)}
                    {pur.supplier ? ` · সাপ্লায়ার: ${pur.supplier}` : ''}
                  </small>
                  <div className="rw">
                    <span className={`bg ${due > 0 ? 'lw' : ''}`}>{badge}</span>
                    <span>
                      <button
                        type="button"
                        className="x"
                        style={{ minWidth: '44px', minHeight: '44px' }}
                        aria-label={`এডিট ক্রয় ${pur.productName}`}
                        onClick={() => setBuyModal({ editing: pur })}
                      >
                        <Ico name="edit" size={16} />
                      </button>
                      <button
                        type="button"
                        className="x"
                        style={{ minWidth: '44px', minHeight: '44px' }}
                        aria-label={`মুছুন ক্রয় ${pur.productName}`}
                        onClick={() => onDeletePurchase(pur)}
                      >
                        ✕
                      </button>
                    </span>
                  </div>
                </div>
              );
            })
          ) : (
            <p className="mu c">{bounds.label} সময়ে কোনো ক্রয় রেকর্ড নেই</p>
          )}
        </>
      )}

      {/* TAB 3: SALES */}
      {subTab === 'sale' && (
        <>
          <div className="grid">
            <div className="st">
              <small>{bounds.label} — মোট বিক্রি</small>
              <b>{money(summary.totalSalesAmount)}</b>
            </div>
            <div className="st">
              <small>আদায় হওয়া লাভ</small>
              <b className={summary.productProfitRecognised >= 0 ? 'gr' : 'ro'}>
                {money(summary.productProfitRecognised)}
              </b>
            </div>
          </div>

          <button
            type="button"
            className="btn"
            style={{ minHeight: '46px' }}
            onClick={() => {
              if (!db.prods.length) {
                onToast('আগে পণ্য যোগ করুন');
                setProdModal({});
              } else {
                setSaleModal({});
              }
            }}
          >
            + নতুন বিক্রি যোগ করুন
          </button>

          {filteredSales.length > 0 ? (
            filteredSales.map((sale) => {
              const sInfo = computeSaleProfitSummary(sale);
              const expProfit = sInfo.totalExpectedProfit;
              const isLoss = expProfit !== null && expProfit < 0;
              return (
                <div key={sale.id} className="card">
                  <div className="rw">
                    <b style={{ fontSize: '17px' }}>{sale.productName}</b>
                    <b>{money(sale.total)}</b>
                  </div>
                  <small className="mu">
                    {tb(sale.date)} · {tb(sale.qty)} পিস × {money(sale.unitPrice)}
                    {sale.customer ? ` · কাস্টমার: ${sale.customer}` : ''}
                  </small>
                  <div className="rw" style={{ fontSize: '13.5px' }}>
                    <span className="mu">
                      কেনা খরচ(COGS):{' '}
                      {sale.costUnknown || sale.totalCogs === null
                        ? '⚠ অজানা'
                        : money(sale.totalCogs)}
                    </span>
                    <span className={isLoss ? 'ro' : 'gr'} style={{ fontWeight: 700 }}>
                      {expProfit === null
                        ? '⚠ লাভ অজানা'
                        : isLoss
                          ? `ক্ষতি: ${money(Math.abs(expProfit))}`
                          : `লাভ: ${money(expProfit)} (আয় ${money(sInfo.recognisedProfitTotal)})`}
                    </span>
                  </div>
                  <div className="rw">
                    <span className={`bg ${sInfo.status !== 'collected' ? 'lw' : ''}`}>
                      {sInfo.statusLabel} · আদায় {money(sInfo.totalCollected)}
                      {sInfo.remainingDue > 0 ? ` · বাকি ${money(sInfo.remainingDue)}` : ''}
                    </span>
                    <span>
                      <button
                        type="button"
                        className="x"
                        style={{ minWidth: '44px', minHeight: '44px' }}
                        aria-label={`এডিট বিক্রি ${sale.productName}`}
                        onClick={() => setSaleModal({ editing: sale })}
                      >
                        <Ico name="edit" size={16} />
                      </button>
                      <button
                        type="button"
                        className="x"
                        style={{ minWidth: '44px', minHeight: '44px' }}
                        aria-label={`মুছুন বিক্রি ${sale.productName}`}
                        onClick={() => onDeleteSale(sale)}
                      >
                        ✕
                      </button>
                    </span>
                  </div>
                </div>
              );
            })
          ) : (
            <p className="mu c">{bounds.label} সময়ে কোনো বিক্রি রেকর্ড নেই</p>
          )}
        </>
      )}

      {/* TAB 4: SUMMARY */}
      {subTab === 'summary' && (
        <>
          <div className="hero" style={{ gap: '10px' }}>
            <small>{bounds.label} · পণ্যের লাভ সারাংশ</small>
            <h1>{money(summary.productProfitRecognised)}</h1>
            <small>পণ্য বিক্রির আদায় হওয়া আয়</small>
            <div className="grid">
              <div>
                <small>মোট বিক্রি</small>
                <b>{money(summary.totalSalesAmount)}</b>
              </div>
              <div>
                <small>কেনা খরচ (COGS)</small>
                <b>{money(summary.totalSalesCogs)}</b>
              </div>
            </div>
          </div>

          <div className="grid">
            <div className="st">
              <small>মোট ক্রয় (তথ্য — খরচ নয়)</small>
              <b>{money(summary.totalPurchasedAmount)}</b>
            </div>
            <div className="st">
              <small>স্টকে আটকে থাকা টাকা</small>
              <b className="gr">{money(summary.stockValue)}</b>
            </div>
            <div className="st">
              <small>আদায় বাকি লাভ</small>
              <b className="ro">{money(summary.unrecognisedProfitTotal)}</b>
            </div>
            <div className="st">
              <small>বিক্রির বকেয়া পাওনা</small>
              <b className="ro">{money(summary.outstandingProductReceivables)}</b>
            </div>
          </div>

          {summary.unknownCostSaleCount > 0 && (
            <div className="info" style={{ background: '#fff0ea', color: '#9c4308' }}>
              ⚠ {tb(summary.unknownCostSaleCount)}টি বিক্রিতে কেনা দাম অজানা থাকায় লাভ ০ ধরা হয়েছে। পণ্যের স্টকে কেনা দাম বসিয়ে ঠিক করতে পারবেন।
            </div>
          )}

          {(summary.bestSellingProduct || summary.mostProfitableProduct) && (
            <div className="card">
              <b>সেরা পণ্য ({bounds.label})</b>
              {summary.bestSellingProduct && (
                <div className="rw" style={{ fontSize: '14px' }}>
                  <span>সর্বাধিক বিক্রি: <b>{summary.bestSellingProduct.productName}</b></span>
                  <span className="gr">
                    {tb(summary.bestSellingProduct.soldQty)} পিস ({money(summary.bestSellingProduct.salesAmount)})
                  </span>
                </div>
              )}
              {summary.mostProfitableProduct && (
                <div className="rw" style={{ fontSize: '14px' }}>
                  <span>সবচেয়ে লাভজনক: <b>{summary.mostProfitableProduct.productName}</b></span>
                  <span className="gr">{money(summary.mostProfitableProduct.recognisedProfit)}</span>
                </div>
              )}
            </div>
          )}

          {summary.productMetrics.length > 0 && (
            <div className="card">
              <b>পণ্যভিত্তিক পারফরম্যান্স ({bounds.label})</b>
              {summary.productMetrics.map((m) => (
                <div key={m.productId} className="rw" style={{ fontSize: '13.5px', borderBottom: '1px solid var(--ln)', paddingBottom: '6px' }}>
                  <div>
                    <b>{m.productName}</b>
                    <small className="mu" style={{ display: 'block' }}>
                      বিক্রি {tb(m.soldQty)} পিস · মোট {money(m.salesAmount)}
                      {m.hasUnknownCost ? ' · ⚠ অজানা খরচ' : ''}
                    </small>
                  </div>
                  <b className={m.recognisedProfit >= 0 ? 'gr' : 'ro'}>
                    {money(m.recognisedProfit)}
                  </b>
                </div>
              ))}
            </div>
          )}

          {lowStockProducts.length > 0 && (
            <div className="card">
              <div className="rw">
                <b>কম স্টক সতর্কতা</b>
                <span className="bg lw">{tb(lowStockProducts.length)}টি পণ্য</span>
              </div>
              {lowStockProducts.map((p) => (
                <div key={p.id} className="rw" style={{ fontSize: '14px' }}>
                  <span>{p.name}</span>
                  <span className="bg lw">{tb(p.qty)} পিস বাকি</span>
                </div>
              ))}
            </div>
          )}
        </>
      )}

      {/* MODALS */}
      {prodModal && (
        <ProductFormSheet
          editing={prodModal.editing}
          unknownCostSaleCount={
            prodModal.editing
              ? (db.sales || []).filter(
                  (s) => s.productId === prodModal.editing!.id && (s.costUnknown || s.cogsPerUnit === null),
                ).length
              : 0
          }
          onClose={() => setProdModal(null)}
          onSave={async (input) => {
            await onSaveProduct(input);
            setProdModal(null);
          }}
        />
      )}

      {buyModal && (
        <PurchaseFormSheet
          prods={db.prods}
          editing={buyModal.editing}
          preselectProductId={buyModal.preselectProductId}
          debts={db.debts}
          onClose={() => setBuyModal(null)}
          onToast={onToast}
          onSave={async (input) => {
            await onSavePurchase(input);
            setBuyModal(null);
          }}
        />
      )}

      {saleModal && (
        <SaleFormSheet
          prods={db.prods}
          editing={saleModal.editing}
          preselectProductId={saleModal.preselectProductId}
          onClose={() => setSaleModal(null)}
          onToast={onToast}
          onConfirmOverstock={(qty, stock, proceed) => {
            onConfirmAction({
              title: 'স্টকের চেয়ে বেশি বিক্রি',
              message: `স্টকে আছে ${tb(stock)} পিস। তবুও ${tb(qty)} পিস বিক্রি করবেন?`,
              confirmLabel: 'হ্যাঁ, বিক্রি করুন',
              tone: 'danger',
              onConfirm: proceed,
            });
          }}
          onSave={async (input) => {
            await onSaveSale(input);
            setSaleModal(null);
          }}
        />
      )}
    </>
  );
};

// ─── Product Add/Edit Sheet ──────────────────────────────────────────────────
const ProductFormSheet: React.FC<{
  editing?: Product;
  unknownCostSaleCount: number;
  onClose: () => void;
  onSave: (input: ProductSaveInput) => Promise<void>;
}> = ({ editing, unknownCostSaleCount, onClose, onSave }) => {
  const [name, setName] = useState(editing?.name || '');
  const [qtyStr, setQtyStr] = useState(editing ? String(editing.qty) : '');
  const [priceStr, setPriceStr] = useState(editing ? String(editing.price || '') : '');
  const [costUnknown, setCostUnknown] = useState(
    editing ? Boolean(editing.costUnknown || !(editing.cost > 0)) : false,
  );
  const [costStr, setCostStr] = useState(
    editing && !editing.costUnknown && editing.cost > 0 ? String(editing.cost) : '',
  );
  const [lowStr, setLowStr] = useState(
    editing?.lowStockThreshold !== undefined ? String(editing.lowStockThreshold) : '2',
  );
  const [backfillSales, setBackfillSales] = useState(true);
  const [busy, setBusy] = useState(false);

  const costNum = parseNumInput(costStr);
  const showBackfillOption =
    Boolean(editing) && unknownCostSaleCount > 0 && !costUnknown && costNum > 0;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setBusy(true);
    try {
      await onSave({
        id: editing?.id,
        name: name.trim(),
        qty: Math.max(0, parseNumInput(qtyStr)),
        price: Math.max(0, parseNumInput(priceStr)),
        cost: costUnknown ? 0 : Math.max(0, costNum),
        costUnknown: costUnknown || costNum <= 0,
        lowStockThreshold: Math.max(0, parseNumInput(lowStr)),
        backfillUnknownSales: showBackfillOption ? backfillSales : false,
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="ov open" role="dialog" aria-modal="true" aria-label={editing ? 'পণ্য এডিট' : 'নতুন পণ্য'}>
      <div className="bk" onClick={() => !busy && onClose()} />
      <form className="sh" onSubmit={submit}>
        <div className="sh-h">
          <b>{editing ? 'পণ্য এডিট' : 'নতুন পণ্য'}</b>
          <button type="button" aria-label="বন্ধ করুন" onClick={onClose} disabled={busy}>
            ✕
          </button>
        </div>

        <label>
          পণ্যের নাম
          <VoiceInput
            voiceLabel="পণ্যের নাম"
            value={name}
            placeholder="যেমন: মটর / চার্জার"
            required
            onValueChange={setName}
          />
        </label>

        <div className="grid">
          <label>
            স্টক (পিস)
            <VoiceInput
              voiceLabel="স্টক পরিমাণ"
              voiceMode="number"
              inputMode="decimal"
              value={qtyStr}
              placeholder="০"
              onValueChange={setQtyStr}
            />
          </label>
          <label>
            বিক্রি দাম (প্রতি পিস)
            <VoiceInput
              voiceLabel="বিক্রি দাম"
              voiceMode="number"
              inputMode="decimal"
              value={priceStr}
              placeholder="০"
              onValueChange={setPriceStr}
            />
          </label>
        </div>

        <label style={{ flexDirection: 'row', alignItems: 'center', gap: '8px', cursor: 'pointer' }}>
          <input
            type="checkbox"
            checked={costUnknown}
            onChange={(e) => setCostUnknown(e.target.checked)}
            style={{ width: '20px', height: '20px' }}
          />
          <span>এখন কেনা দাম অজানা রাখুন</span>
        </label>

        <div className={costUnknown ? '' : 'grid'}>
          {!costUnknown && (
            <label>
              কেনা দাম (প্রতি পিস)
              <VoiceInput
                voiceLabel="কেনা দাম"
                voiceMode="number"
                inputMode="decimal"
                value={costStr}
                placeholder="০"
                onValueChange={setCostStr}
              />
            </label>
          )}
          <label>
            কম স্টক সতর্কতা (পিস)
            <VoiceInput
              voiceLabel="কম স্টক সতর্কতা"
              voiceMode="number"
              inputMode="numeric"
              value={lowStr}
              placeholder="২"
              onValueChange={setLowStr}
            />
          </label>
        </div>

        {showBackfillOption && (
          <label
            className="info"
            style={{ flexDirection: 'row', alignItems: 'center', gap: '8px', cursor: 'pointer' }}
          >
            <input
              type="checkbox"
              checked={backfillSales}
              onChange={(e) => setBackfillSales(e.target.checked)}
              style={{ width: '20px', height: '20px' }}
            />
            <span>
              আগের {tb(unknownCostSaleCount)}টি অজানা-খরচ বিক্রিতে প্রতি পিস {money(costNum)} বসান
            </span>
          </label>
        )}

        <button type="submit" className="btn" disabled={busy || !name.trim()}>
          {busy ? 'সেভ হচ্ছে…' : '✔ সেভ করুন'}
        </button>
      </form>
    </div>
  );
};

// ─── Purchase Add/Edit Sheet ─────────────────────────────────────────────────
const PurchaseFormSheet: React.FC<{
  prods: Product[];
  editing?: Purchase;
  preselectProductId?: string;
  debts: Debt[];
  onClose: () => void;
  onToast: (m: string) => void;
  onSave: (input: PurchaseSaveInput) => Promise<void>;
}> = ({ prods, editing, preselectProductId, debts, onClose, onToast, onSave }) => {
  const initialMode: 'existing' | 'new' =
    editing || preselectProductId || prods.length > 0 ? 'existing' : 'new';
  const [prodMode, setProdMode] = useState<'existing' | 'new'>(initialMode);
  const [selectedPid, setSelectedPid] = useState(
    editing?.productId || preselectProductId || prods[0]?.id || '',
  );
  const [newProdName, setNewProdName] = useState('');
  const [qtyStr, setQtyStr] = useState(editing ? String(editing.qty) : '1');
  const [isPerUnit, setIsPerUnit] = useState(true);
  const [priceStr, setPriceStr] = useState(
    editing ? String(editing.unitCost) : '',
  );
  const [date, setDate] = useState(editing?.date || day());
  const [sellingPriceStr, setSellingPriceStr] = useState(
    editing?.sellingPrice ? String(editing.sellingPrice) : '',
  );
  const [supplier, setSupplier] = useState(editing?.supplier || '');
  const [payMode, setPayMode] = useState<'cash' | 'partial' | 'credit'>(() => {
    if (!editing) return 'cash';
    if (editing.paidNow >= editing.totalCost) return 'cash';
    return editing.paidNow > 0 ? 'partial' : 'credit';
  });
  const [paidNowStr, setPaidNowStr] = useState(
    editing ? String(editing.paidNow) : '',
  );
  const [busy, setBusy] = useState(false);

  const qty = Math.max(0, parseNumInput(qtyStr));
  const rawInputPrice = Math.max(0, parseNumInput(priceStr));
  const { unitCost, totalCost } = computePurchaseCosts({
    qty,
    unitCost: rawInputPrice,
    totalCost: rawInputPrice,
    isPerUnit,
  });

  const paidNow =
    payMode === 'cash'
      ? totalCost
      : payMode === 'credit'
        ? 0
        : clamp(parseNumInput(paidNowStr), 0, totalCost);

  const selectedProd = prods.find((p) => p.id === selectedPid);
  const previewAvg =
    prodMode === 'existing' && selectedProd && !editing
      ? computeWeightedAverageCost({
          currentQty: selectedProd.qty,
          currentCost: selectedProd.cost,
          currentCostUnknown: selectedProd.costUnknown,
          addedQty: qty,
          addedUnitCost: unitCost,
        }).nextCost
      : unitCost;

  const linkedDebt = editing?.debtId ? debts.find((d) => d.id === editing.debtId) : undefined;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (prodMode === 'existing' && !selectedPid) {
      onToast('পণ্য বেছে নিন');
      return;
    }
    if (prodMode === 'new' && !newProdName.trim()) {
      onToast('নতুন পণ্যের নাম দিন');
      return;
    }
    if (qty <= 0 || totalCost <= 0) {
      onToast('সঠিক পরিমাণ ও দাম দিন');
      return;
    }
    if (paidNow < totalCost && !supplier.trim()) {
      onToast('বাকি থাকলে সাপ্লায়ারের নাম দিন');
      return;
    }
    if (linkedDebt && paidNow > totalCost) {
      onToast('পরিশোধ মোট দামের বেশি হতে পারে না');
      return;
    }
    setBusy(true);
    try {
      await onSave({
        id: editing?.id,
        productId: prodMode === 'existing' ? selectedPid : undefined,
        newProductName: prodMode === 'new' ? newProdName.trim() : undefined,
        qty,
        unitCost,
        totalCost,
        date,
        supplier: supplier.trim(),
        sellingPrice: parseNumInput(sellingPriceStr) > 0 ? parseNumInput(sellingPriceStr) : undefined,
        paidNow,
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="ov open" role="dialog" aria-modal="true" aria-label={editing ? 'ক্রয় এডিট' : 'নতুন ক্রয়'}>
      <div className="bk" onClick={() => !busy && onClose()} />
      <form className="sh" onSubmit={submit}>
        <div className="sh-h">
          <b>{editing ? 'ক্রয় এডিট' : 'পণ্য ক্রয়'}</b>
          <button type="button" aria-label="বন্ধ করুন" onClick={onClose} disabled={busy}>
            ✕
          </button>
        </div>

        {!editing && prods.length > 0 && (
          <div className="tabs">
            <button
              type="button"
              className={prodMode === 'existing' ? 'on' : ''}
              onClick={() => setProdMode('existing')}
            >
              বিদ্যমান পণ্য
            </button>
            <button
              type="button"
              className={prodMode === 'new' ? 'on' : ''}
              onClick={() => setProdMode('new')}
            >
              + নতুন পণ্য
            </button>
          </div>
        )}

        {prodMode === 'existing' ? (
          <label>
            পণ্য
            <select
              value={selectedPid}
              disabled={Boolean(editing)}
              onChange={(e) => setSelectedPid(e.target.value)}
            >
              {prods.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} (স্টক {tb(p.qty)})
                </option>
              ))}
            </select>
          </label>
        ) : (
          <label>
            নতুন পণ্যের নাম
            <VoiceInput
              voiceLabel="নতুন পণ্যের নাম"
              value={newProdName}
              placeholder="যেমন: মটর / চার্জার"
              onValueChange={setNewProdName}
            />
          </label>
        )}

        <div className="chips">
          <button
            type="button"
            className={`chip ${isPerUnit ? 'on' : ''}`}
            style={{ minHeight: '44px' }}
            onClick={() => {
              if (!isPerUnit) {
                setPriceStr(unitCost > 0 ? String(unitCost) : '');
                setIsPerUnit(true);
              }
            }}
          >
            প্রতি পিস দাম
          </button>
          <button
            type="button"
            className={`chip ${!isPerUnit ? 'on' : ''}`}
            style={{ minHeight: '44px' }}
            onClick={() => {
              if (isPerUnit) {
                setPriceStr(totalCost > 0 ? String(totalCost) : '');
                setIsPerUnit(false);
              }
            }}
          >
            মোট ক্রয় মূল্য
          </button>
        </div>

        <div className="grid">
          <label>
            পরিমাণ (পিস)
            <VoiceInput
              voiceLabel="পরিমাণ"
              voiceMode="number"
              inputMode="decimal"
              value={qtyStr}
              onValueChange={setQtyStr}
            />
          </label>
          <label>
            {isPerUnit ? 'প্রতি পিস কেনা দাম' : 'মোট কেনা দাম'}
            <VoiceInput
              voiceLabel="কেনা দাম"
              voiceMode="number"
              inputMode="decimal"
              value={priceStr}
              placeholder="০"
              onValueChange={setPriceStr}
            />
          </label>
        </div>

        <div className="grid">
          <label>
            তারিখ
            <VoiceInput
              voiceLabel="তারিখ"
              type="date"
              value={date}
              onValueChange={(val) => setDate(val || day())}
            />
          </label>
          <label>
            বিক্রি দাম (ঐচ্ছিক)
            <VoiceInput
              voiceLabel="বিক্রি দাম"
              voiceMode="number"
              inputMode="decimal"
              value={sellingPriceStr}
              placeholder={selectedProd?.price ? String(selectedProd.price) : '০'}
              onValueChange={setSellingPriceStr}
            />
          </label>
        </div>

        <div className="chips">
          {(
            [
              ['cash', 'নগদ পরিশোধ'],
              ['partial', 'আংশিক পরিশোধ'],
              ['credit', 'সম্পূর্ণ বাকি'],
            ] as const
          ).map(([k, lbl]) => (
            <button
              key={k}
              type="button"
              className={`chip ${payMode === k ? 'on' : ''}`}
              style={{ minHeight: '44px' }}
              onClick={() => setPayMode(k)}
            >
              {lbl}
            </button>
          ))}
        </div>

        {payMode === 'partial' && (
          <label>
            এখন কত টাকা দিলেন?
            <VoiceInput
              voiceLabel="নগদ পরিশোধ"
              voiceMode="number"
              inputMode="decimal"
              value={paidNowStr}
              placeholder="০"
              onValueChange={setPaidNowStr}
            />
          </label>
        )}

        <label>
          সাপ্লায়ার {payMode !== 'cash' ? '(আবশ্যক)' : '(ঐচ্ছিক)'}
          <VoiceInput
            voiceLabel="সাপ্লায়ার"
            value={supplier}
            placeholder="মহাজন / দোকানের নাম"
            onValueChange={setSupplier}
          />
        </label>

        <div className="info">
          প্রতি পিস: {money(unitCost)} · মোট ক্রয়: <b>{money(totalCost)}</b>
          {qty > 0 && unitCost > 0 && (
            <>
              <br />
              গড় কেনা দাম হবে: {money(previewAvg)}
            </>
          )}
          {paidNow < totalCost && (
            <>
              <br />
              বাকি (দেনা-ক্রয়): <b>{money(round2(totalCost - paidNow))}</b>
            </>
          )}
        </div>

        <button type="submit" className="btn" disabled={busy}>
          {busy ? 'সেভ হচ্ছে…' : '✔ ক্রয় সেভ করুন'}
        </button>
      </form>
    </div>
  );
};

// ─── Sale Add/Edit Sheet ─────────────────────────────────────────────────────
const SaleFormSheet: React.FC<{
  prods: Product[];
  editing?: Sale;
  preselectProductId?: string;
  onClose: () => void;
  onToast: (m: string) => void;
  onConfirmOverstock: (qty: number, stock: number, proceed: () => Promise<void>) => void;
  onSave: (input: SaleSaveInput) => Promise<void>;
}> = ({
  prods,
  editing,
  preselectProductId,
  onClose,
  onToast,
  onConfirmOverstock,
  onSave,
}) => {
  const [selectedPid, setSelectedPid] = useState(
    editing?.productId || preselectProductId || prods[0]?.id || '',
  );
  const selectedProd = prods.find((p) => p.id === selectedPid) || prods[0];

  const [qtyStr, setQtyStr] = useState(editing ? String(editing.qty) : '1');
  const [isPerUnit, setIsPerUnit] = useState(true);
  const [priceStr, setPriceStr] = useState(() => {
    if (editing) return String(editing.unitPrice);
    const p = prods.find((x) => x.id === (preselectProductId || prods[0]?.id));
    return p && p.price > 0 ? String(p.price) : '';
  });
  const [date, setDate] = useState(editing?.date || day());
  const [customer, setCustomer] = useState(editing?.customer || '');
  const [payMode, setPayMode] = useState<'cash' | 'partial' | 'credit'>(() => {
    if (!editing) return 'cash';
    if (editing.paidNow >= editing.total) return 'cash';
    return editing.paidNow > 0 ? 'partial' : 'credit';
  });
  const [paidNowStr, setPaidNowStr] = useState(editing ? String(editing.paidNow) : '');
  const [busy, setBusy] = useState(false);

  const qty = Math.max(0, parseNumInput(qtyStr));
  const rawInput = Math.max(0, parseNumInput(priceStr));
  const unitPrice = isPerUnit
    ? round2(rawInput)
    : qty > 0
      ? round2(rawInput / qty)
      : 0;
  const total = isPerUnit ? round2(unitPrice * qty) : round2(rawInput);

  const paidNow =
    payMode === 'cash'
      ? total
      : payMode === 'credit'
        ? 0
        : clamp(parseNumInput(paidNowStr), 0, total);

  const cogsSnap = editing
    ? {
        cogsPerUnit: editing.cogsPerUnit,
        totalCogs: editing.cogsPerUnit !== null ? round2(editing.cogsPerUnit * qty) : null,
        costUnknown: editing.costUnknown,
      }
    : selectedProd
      ? computeSaleCogsSnapshot(selectedProd, qty)
      : { cogsPerUnit: null, totalCogs: null, costUnknown: true };

  const expectedProfit =
    cogsSnap.costUnknown || cogsSnap.totalCogs === null
      ? null
      : round2(total - cogsSnap.totalCogs);
  const immediateProfit =
    expectedProfit === null || cogsSnap.totalCogs === null
      ? 0
      : expectedProfit >= 0
        ? round2(clamp(paidNow - cogsSnap.totalCogs, 0, expectedProfit))
        : total > 0
          ? round2(expectedProfit * clamp(paidNow / total, 0, 1))
          : expectedProfit;

  const effectiveStock = selectedProd
    ? editing && editing.productId === selectedProd.id
      ? round2(selectedProd.qty + editing.qty)
      : selectedProd.qty
    : 0;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedProd) {
      onToast('পণ্য বেছে নিন');
      return;
    }
    if (qty <= 0 || total <= 0) {
      onToast('সঠিক পরিমাণ ও বিক্রি দাম দিন');
      return;
    }
    if (paidNow < total && !customer.trim()) {
      onToast('বাকি থাকলে কাস্টমারের নাম দিন');
      return;
    }

    const doSave = async () => {
      setBusy(true);
      try {
        await onSave({
          id: editing?.id,
          productId: selectedProd.id,
          qty,
          unitPrice,
          total,
          date,
          customer: customer.trim(),
          paidNow,
        });
      } finally {
        setBusy(false);
      }
    };

    if (qty > effectiveStock) {
      onConfirmOverstock(qty, effectiveStock, doSave);
      return;
    }
    await doSave();
  };

  return (
    <div className="ov open" role="dialog" aria-modal="true" aria-label={editing ? 'বিক্রি এডিট' : 'নতুন বিক্রি'}>
      <div className="bk" onClick={() => !busy && onClose()} />
      <form className="sh" onSubmit={submit}>
        <div className="sh-h">
          <b>{editing ? 'বিক্রি এডিট' : 'পণ্য বিক্রি'}</b>
          <button type="button" aria-label="বন্ধ করুন" onClick={onClose} disabled={busy}>
            ✕
          </button>
        </div>

        <label>
          পণ্য
          <select
            value={selectedPid}
            disabled={Boolean(editing)}
            onChange={(e) => {
              const pid = e.target.value;
              setSelectedPid(pid);
              const nextP = prods.find((x) => x.id === pid);
              if (nextP && isPerUnit) setPriceStr(nextP.price > 0 ? String(nextP.price) : '');
            }}
          >
            {prods.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} (স্টক {tb(p.qty)} পিস)
              </option>
            ))}
          </select>
        </label>

        <div className="chips">
          <button
            type="button"
            className={`chip ${isPerUnit ? 'on' : ''}`}
            style={{ minHeight: '44px' }}
            onClick={() => {
              if (!isPerUnit) {
                setPriceStr(unitPrice > 0 ? String(unitPrice) : '');
                setIsPerUnit(true);
              }
            }}
          >
            প্রতি পিস বিক্রি দাম
          </button>
          <button
            type="button"
            className={`chip ${!isPerUnit ? 'on' : ''}`}
            style={{ minHeight: '44px' }}
            onClick={() => {
              if (isPerUnit) {
                setPriceStr(total > 0 ? String(total) : '');
                setIsPerUnit(false);
              }
            }}
          >
            মোট বিক্রি দাম
          </button>
        </div>

        <div className="grid">
          <label>
            পরিমাণ (পিস)
            <VoiceInput
              voiceLabel="পরিমাণ"
              voiceMode="number"
              inputMode="decimal"
              value={qtyStr}
              onValueChange={setQtyStr}
            />
          </label>
          <label>
            {isPerUnit ? 'প্রতি পিস দাম' : 'মোট দাম'}
            <VoiceInput
              voiceLabel="বিক্রি দাম"
              voiceMode="number"
              inputMode="decimal"
              value={priceStr}
              placeholder="০"
              onValueChange={setPriceStr}
            />
          </label>
        </div>

        <label>
          তারিখ
          <VoiceInput
            voiceLabel="তারিখ"
            type="date"
            value={date}
            onValueChange={(val) => setDate(val || day())}
          />
        </label>

        <div className="chips">
          {(
            [
              ['cash', 'নগদ আদায়'],
              ['partial', 'আংশিক আদায়'],
              ['credit', 'সম্পূর্ণ বাকি'],
            ] as const
          ).map(([k, lbl]) => (
            <button
              key={k}
              type="button"
              className={`chip ${payMode === k ? 'on' : ''}`}
              style={{ minHeight: '44px' }}
              onClick={() => setPayMode(k)}
            >
              {lbl}
            </button>
          ))}
        </div>

        {payMode === 'partial' && (
          <label>
            এখন কত টাকা আদায় হলো?
            <VoiceInput
              voiceLabel="নগদ আদায়"
              voiceMode="number"
              inputMode="decimal"
              value={paidNowStr}
              placeholder="০"
              onValueChange={setPaidNowStr}
            />
          </label>
        )}

        <label>
          কাস্টমার {payMode !== 'cash' ? '(আবশ্যক)' : '(ঐচ্ছিক)'}
          <VoiceInput
            voiceLabel="কাস্টমার"
            value={customer}
            placeholder="কাস্টমারের নাম"
            onValueChange={setCustomer}
          />
        </label>

        <div
          className="info"
          style={
            cogsSnap.costUnknown || (expectedProfit !== null && expectedProfit < 0)
              ? { background: '#fff0ea', color: '#9c4308' }
              : undefined
          }
        >
          মোট বিক্রি: <b>{money(total)}</b> · কেনা খরচ(COGS):{' '}
          {cogsSnap.costUnknown || cogsSnap.totalCogs === null
            ? '⚠ কেনা দাম অজানা'
            : money(cogsSnap.totalCogs)}
          <br />
          {expectedProfit === null
            ? '⚠ কেনা দাম না থাকায় আয় ০ ধরা হবে'
            : expectedProfit < 0
              ? `মোট ক্ষতি: ${money(Math.abs(expectedProfit))} · আজকের আয়ে যোগ হবে: ${money(immediateProfit)}`
              : `মোট লাভ: ${money(expectedProfit)} · আজকের আয়ে যোগ হবে: ${money(immediateProfit)}`}
          {paidNow < total && (
            <>
              <br />
              বাকি (পাওনা-বিক্রি): <b>{money(round2(total - paidNow))}</b>
            </>
          )}
        </div>

        <button type="submit" className="btn" disabled={busy}>
          {busy ? 'সেভ হচ্ছে…' : '✔ বিক্রি সেভ করুন'}
        </button>
      </form>
    </div>
  );
};
