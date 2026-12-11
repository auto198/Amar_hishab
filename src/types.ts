import type { AiAction } from './utils/aiTools';

export type PageKey = 'home' | 'tx' | 'prods' | 'debts' | 'report' | 'set' | 'chat' | 'notes';

export type TxType = 'income' | 'expense';
export type DebtKind = 'receive' | 'pay';

export type DebtType =
  | 'sale_receivable' // পাওনা-বিক্রি
  | 'service_receivable' // পাওনা-সার্ভিস
  | 'loan_given' // ধার দিয়েছি
  | 'purchase_payable' // দেনা-ক্রয়
  | 'expense_payable' // দেনা-খরচ
  | 'loan_taken'; // ধার নিয়েছি

export type FormIntent = 'income' | 'expense' | 'receive' | 'pay' | 'sale' | 'buy' | 'prod';

export type ExpenseCategory =
  | 'বিদ্যুৎ'
  | 'ভাড়া'
  | 'বেতন'
  | 'পণ্য কেনা'
  | 'খাবার'
  | 'যাতায়াত'
  | 'মেরামত'
  | 'অন্যান্য';

export type ReportRangeKey =
  | 'today'
  | 'yest'
  | 'this_week'
  | 'last_week'
  | 'this_month'
  | 'last_month'
  | 'custom';

export type ProductPeriodKey = 'today' | 'week' | 'month' | 'all';

export interface ReportSelection {
  rangeKey: ReportRangeKey;
  customFrom?: string;
  customTo?: string;
  labelOverride?: string;
}

export type SpendBucket = 'product' | 'shop_expense' | 'personal_expense';

export type MemoryBucket =
  | 'product_purchase'
  | 'product_sale'
  | 'shop_expense'
  | 'personal_expense'
  | 'other_income';

export type MemoryRuleSource = 'user_confirmed' | 'user_corrected' | 'inferred';

export type ClassifierBucket = SpendBucket | 'income_other' | MemoryBucket;

export type CatalogBucket = 'product' | 'personal' | 'ask';

export interface CatalogItemDoc {
  id: string;
  name: string;
  aliases: string[];
  bucket: CatalogBucket;
  uncertain: boolean;
  confirmed?: boolean;
  source?: string;
}

export interface CatalogMeta {
  version: number;
  shopExpenseKeywords: string[];
  personalExpenseKeywords: string[];
  itemCount: number;
}

export interface UserItemRule {
  id: string;
  uid: string;
  normalizedItem: string;
  displayName: string;
  bucket: SpendBucket | MemoryBucket;
  category?: ExpenseCategory;
  source?: MemoryRuleSource;
  count?: number;
  lastUsedMs?: number;
  conflict?: boolean;
  createdAtMs?: number;
  updatedAtMs?: number;
}

export interface ProductAlias {
  id: string;
  uid: string;
  normalizedAlias: string;
  aliasText: string;
  productId: string;
  productName: string;
  createdAtMs?: number;
  updatedAtMs?: number;
}

export interface ProductStatsPurchaseSnapshot {
  date: string;
  qty: number;
  unitCost: number;
}

export interface ProductStatsSaleSnapshot {
  date: string;
  qty: number;
  unitPrice: number;
}

export interface ProductStats {
  id: string;
  uid: string;
  productId: string;
  productName: string;
  lastPurchase?: ProductStatsPurchaseSnapshot;
  lastSale?: ProductStatsSaleSnapshot;
  typicalCost?: number;
  typicalPrice?: number;
  purchaseCount: number;
  saleCount: number;
  updatedAtMs?: number;
}

export interface PendingBucketClarification {
  rawText: string;
  normalizedItemKey: string;
  displayItemName: string;
  amount: number;
  qty: number;
  unitCost?: number;
  totalCost?: number;
  isPerUnit?: boolean;
  date?: string;
}

export type PendingMemoryClarification =
  | {
      kind: 'missing_qty';
      rawText: string;
      productName: string;
      unitCost: number;
      sellingPrice?: number;
      supplier?: string;
      paidNow?: number;
      isCreditBuy?: boolean;
      createNewProduct?: boolean;
      noisyBuyRecovered?: boolean;
      matchedProductId?: string;
      date?: string;
    }
  | {
      kind: 'alias_confirm';
      rawText: string;
      spokenVariant: string;
      normalizedAlias: string;
      candidateProductId: string;
      candidateProductName: string;
      intent: 'buy' | 'sale' | 'sell_price';
      qty?: number;
      hasExplicitQty?: boolean;
      unitCost?: number;
      totalCost?: number;
      unitPrice?: number;
      total?: number;
      paidNow?: number;
      isCredit?: boolean;
      supplier?: string;
      customer?: string;
      noisyBuyRecovered?: boolean;
      date?: string;
    };

export interface Transaction {
  id: string;
  type: TxType;
  amt: number;
  note: string;
  cat?: ExpenseCategory | string;
  personal?: boolean;
  info?: string;
  date: string; // YYYY-MM-DD
  pid?: string;
  q?: number;
  k?: string; // legacy 'buy'
  source?: 'manual' | 'legacy';
  migrated?: boolean;
}

export interface Product {
  id: string;
  name: string;
  qty: number;
  price: number;
  cost: number;
  costUnknown?: boolean;
  lowStockThreshold?: number;
}

export interface Purchase {
  id: string;
  productId: string;
  productName: string;
  qty: number;
  unitCost: number;
  totalCost: number;
  date: string; // YYYY-MM-DD
  supplier?: string;
  paidNow: number;
  debtId?: string;
  sellingPrice?: number;
  migratedFromTxId?: string;
}

export interface SaleCollection {
  id: string;
  a: number;
  date: string; // YYYY-MM-DD
}

export interface Sale {
  id: string;
  productId: string;
  productName: string;
  qty: number;
  unitPrice: number;
  total: number;
  cogsPerUnit: number | null;
  totalCogs: number | null;
  costUnknown: boolean;
  date: string; // YYYY-MM-DD
  customer?: string;
  paidNow: number;
  collections: SaleCollection[];
  debtId?: string;
  migratedFromTxId?: string;
}

export interface DebtPayment {
  id?: string;
  a: number;
  date: string;
}

export interface Debt {
  id: string;
  kind: DebtKind;
  debtType?: DebtType;
  person: string;
  amt: number;
  paid: number;
  note: string;
  date: string;
  phone: string;
  photo: string;
  pays: DebtPayment[];
  saleId?: string;
  purchaseId?: string;
  cat?: string;
}

export interface NoteItem {
  id: string;
  title: string;
  text: string;
  pinned?: boolean;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface AppData {
  tx: Transaction[];
  debts: Debt[];
  prods: Product[];
  purchases: Purchase[];
  sales: Sale[];
}

export interface UserProfile {
  uid: string;
  name: string;
  biz: string;
  ph: string;
  email: string;
  profileComplete: boolean;
  deductPersonalFromProfit?: boolean;
}

export type SubStatus = 'trial' | 'active' | 'expired' | 'cancelled';

export interface UserSubscription {
  uid: string;
  status: SubStatus;
  expiryMs: number;
  trialUsed: boolean;
  updatedBy: string;
}

export interface AppConfig {
  adminEmail: string;
  price: number;
  trialDays: number;
  bkashNumber: string;
  whatsappNumber: string;
  rateLimitPerMin: number;
  notifyCustomerEmail: boolean;
}

export type EmailNotifyStatus = 'sending' | 'sent' | 'failed';

export interface PaymentRequest {
  id: string;
  uid: string;
  userEmail: string;
  userName: string;
  shopName: string;
  userPhone?: string;
  senderBkash: string;
  trxId: string;
  amount: number;
  plan?: string;
  currentExpiryMs?: number;
  status: 'pending' | 'approved' | 'rejected';
  adminNote?: string;
  emailStatus?: EmailNotifyStatus;
  emailError?: string;
  emailSentAtMs?: number;
  approvedAtMs?: number;
  approvedBy?: string;
  rejectedAtMs?: number;
  createdAtMs: number;
}

export interface FormDraft {
  type: FormIntent;
  amt: number;
  note: string;
  cat?: ExpenseCategory;
  personal?: boolean;
  debtType?: DebtType;
  person: string;
  pid: string;
  qty: number;
  name: string;
  cost: number;
  price: number;
  phone: string;
  photo: string;
  date?: string;
  supplier?: string;
  paidNow?: number;
  heard?: string;
}

export interface ParsedResult {
  S?: FormDraft;
  ans?: string;
}

export interface ChatMessage {
  u?: 1;
  t: string;
  act?: FormDraft;
  actions?: AiAction[];
  clarification?: {
    question: string;
    options: string[];
  };
}

export interface CachedAiAdvice {
  id: string;
  uid: string;
  periodKey: string;
  tips: string[];
  createdAtMs: number;
}
