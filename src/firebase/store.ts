import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
  writeBatch,
  type Unsubscribe,
} from 'firebase/firestore';
import type {
  AppConfig,
  AppData,
  CachedAiAdvice,
  CatalogBucket,
  CatalogItemDoc,
  CatalogMeta,
  Debt,
  DebtType,
  ExpenseCategory,
  MemoryBucket,
  MemoryRuleSource,
  NoteItem,
  PaymentRequest,
  Product,
  ProductAlias,
  ProductStats,
  Purchase,
  Sale,
  SpendBucket,
  SubStatus,
  Transaction,
  UserItemRule,
  UserProfile,
  UserSubscription,
} from '../types';
import { uid as makeId } from '../utils/bengali';
import { normalizeItemKey } from '../utils/bucketClassifier';
import { DEFAULT_CATALOG_META, fetchBundledCatalog } from '../utils/catalogLoader';
import {
  computeNextProductStats,
  mergeUserItemRuleUpdate,
  normalizeAliasKey,
} from '../utils/productMemory';
import {
  BOOTSTRAP_ADMIN_EMAIL,
  computeRenewedExpiryMs,
  isVerifiedAdmin,
  normalizeEmail,
} from '../utils/subscription';
import { db, auth } from './config';
import { handleFirestoreError, OperationType } from './errors';

export { BOOTSTRAP_ADMIN_EMAIL };

export const DEFAULT_APP_CONFIG: AppConfig = {
  adminEmail: BOOTSTRAP_ADMIN_EMAIL,
  price: 499,
  trialDays: 0,
  bkashNumber: '01603754655',
  whatsappNumber: '+8801603754655',
  rateLimitPerMin: 20,
  notifyCustomerEmail: true,
};

function sanitizeId(raw: string): string {
  const cleaned = String(raw || '').replace(/[^a-zA-Z0-9_-]/g, '');
  return cleaned.length >= 1 && cleaned.length <= 128 ? cleaned : makeId();
}

function toMs(val: unknown): number {
  if (val instanceof Timestamp) return val.toMillis();
  if (val && typeof (val as { toMillis?: () => number }).toMillis === 'function') {
    return (val as { toMillis: () => number }).toMillis();
  }
  if (typeof val === 'number') return val;
  return 0;
}

function parseAppConfigData(d: Record<string, unknown>): AppConfig {
  const rawPrice = Number(d.price);
  const rawTrial = Number(d.trialDays);
  const rawRate = Number(d.rateLimitPerMin);
  return {
    adminEmail: normalizeEmail(String(d.adminEmail || '')) || BOOTSTRAP_ADMIN_EMAIL,
    price: Number.isFinite(rawPrice) ? rawPrice : DEFAULT_APP_CONFIG.price,
    trialDays: Number.isFinite(rawTrial) ? rawTrial : DEFAULT_APP_CONFIG.trialDays,
    bkashNumber: String(d.bkashNumber || DEFAULT_APP_CONFIG.bkashNumber),
    whatsappNumber: String(d.whatsappNumber ?? DEFAULT_APP_CONFIG.whatsappNumber),
    rateLimitPerMin: Number.isFinite(rawRate) ? rawRate : DEFAULT_APP_CONFIG.rateLimitPerMin,
    notifyCustomerEmail:
      typeof d.notifyCustomerEmail === 'boolean' ? d.notifyCustomerEmail : true,
  };
}

export async function fetchAppConfig(): Promise<AppConfig> {
  try {
    const snap = await getDoc(doc(db, 'config', 'app'));
    if (!snap.exists()) return DEFAULT_APP_CONFIG;
    return parseAppConfigData(snap.data());
  } catch {
    return DEFAULT_APP_CONFIG;
  }
}

export function subscribeAppConfig(onConfig: (cfg: AppConfig) => void): Unsubscribe {
  return onSnapshot(
    doc(db, 'config', 'app'),
    (snap) => {
      if (snap.exists()) {
        onConfig(parseAppConfigData(snap.data()));
      } else {
        onConfig(DEFAULT_APP_CONFIG);
      }
    },
    () => {
      // Ignore transient listener errors on config doc; initial defaults remain active
    },
  );
}

export async function ensureAdminConfigSeeded(
  email: string | null | undefined,
  emailVerified: boolean,
  currentConfigAdminEmail?: string | null,
): Promise<void> {
  if (!isVerifiedAdmin({ email, emailVerified, adminEmailFromConfig: currentConfigAdminEmail })) {
    return;
  }
  const path = 'config/app';
  try {
    // Ensure Firebase ID token carries email_verified: true before privileged Firestore write
    if (auth.currentUser?.emailVerified) {
      const tokenRes = await auth.currentUser.getIdTokenResult();
      if (tokenRes.claims.email_verified !== true) {
        await auth.currentUser.getIdToken(true);
      }
    }

    const ref = doc(db, 'config', 'app');
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      await setDoc(ref, {
        ...DEFAULT_APP_CONFIG,
        updatedAt: serverTimestamp(),
      });
    } else {
      const d = snap.data();
      const curAdmin = normalizeEmail(String(d.adminEmail || ''));
      const curBkash = String(d.bkashNumber || '').trim();
      const curWa = String(d.whatsappNumber || '').trim();
      const needsMigration =
        curAdmin === '' ||
        curBkash === '01700000000' ||
        curBkash.length < 11 ||
        curWa === '8801700000000';

      if (needsMigration) {
        const parsed = parseAppConfigData(d);
        await setDoc(ref, {
          adminEmail: BOOTSTRAP_ADMIN_EMAIL,
          price: Math.max(0, Math.min(100000, Math.round(parsed.price))),
          trialDays: 0,
          bkashNumber:
            curBkash && curBkash !== '01700000000' && curBkash.length >= 11
              ? curBkash.slice(0, 20)
              : DEFAULT_APP_CONFIG.bkashNumber,
          whatsappNumber:
            curWa && curWa !== '8801700000000'
              ? curWa.slice(0, 20)
              : DEFAULT_APP_CONFIG.whatsappNumber,
          rateLimitPerMin: Math.max(1, Math.min(1000, Math.round(parsed.rateLimitPerMin))),
          notifyCustomerEmail: parsed.notifyCustomerEmail,
          updatedAt: serverTimestamp(),
        });
      }
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function saveAppConfig(cfg: AppConfig): Promise<void> {
  const path = 'config/app';
  try {
    const rawPrice = Number(cfg.price);
    const rawTrial = Number(cfg.trialDays);
    const rawRate = Number(cfg.rateLimitPerMin);
    const adminEmail =
      normalizeEmail(cfg.adminEmail).slice(0, 150) || BOOTSTRAP_ADMIN_EMAIL;

    await setDoc(doc(db, 'config', 'app'), {
      adminEmail,
      price: Math.max(0, Math.min(100000, Math.round(Number.isFinite(rawPrice) ? rawPrice : 499))),
      trialDays: Math.max(0, Math.min(90, Math.round(Number.isFinite(rawTrial) ? rawTrial : 0))),
      bkashNumber: cfg.bkashNumber.trim().slice(0, 20) || DEFAULT_APP_CONFIG.bkashNumber,
      whatsappNumber: cfg.whatsappNumber.trim().slice(0, 20),
      rateLimitPerMin: Math.max(1, Math.min(1000, Math.round(Number.isFinite(rawRate) ? rawRate : 20))),
      notifyCustomerEmail: cfg.notifyCustomerEmail !== false,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export interface PendingSignupProfile {
  email: string;
  name: string;
  biz: string;
  ph: string;
}

let pendingSignup: PendingSignupProfile | null = null;

export function setPendingSignupProfile(info: PendingSignupProfile | null): void {
  pendingSignup = info;
}

export function consumePendingSignupProfile(email: string): PendingSignupProfile | null {
  if (!pendingSignup) return null;
  if (pendingSignup.email.toLowerCase() !== email.toLowerCase()) return null;
  const matched = pendingSignup;
  pendingSignup = null;
  return matched;
}

export async function ensureUserProfileAndTrial(params: {
  uid: string;
  email: string;
  name?: string;
  biz?: string;
  ph?: string;
  profileComplete?: boolean;
  trialDays: number;
  isAdmin?: boolean;
}): Promise<{ profile: UserProfile; sub: UserSubscription | null }> {
  const { uid, email, isAdmin = false } = params;
  const userPath = `users/${uid}`;
  const userRef = doc(db, 'users', uid);

  let profile: UserProfile;
  try {
    const userSnap = await getDoc(userRef);
    if (!userSnap.exists()) {
      const cleanName = (params.name || '').trim().slice(0, 100) || 'ব্যবহারকারী';
      const cleanBiz = (params.biz || '').trim().slice(0, 120) || 'আমার ব্যবসা';
      const cleanPh = (params.ph || '').trim().slice(0, 20);
      const complete = isAdmin ? true : (params.profileComplete ?? Boolean(params.name && params.ph));

      await setDoc(userRef, {
        uid,
        name: cleanName,
        biz: cleanBiz,
        ph: cleanPh,
        email: email.slice(0, 150),
        profileComplete: complete,
        deductPersonalFromProfit: true,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      profile = {
        uid,
        name: cleanName,
        biz: cleanBiz,
        ph: cleanPh,
        email,
        profileComplete: complete,
        deductPersonalFromProfit: true,
      };
    } else {
      const d = userSnap.data();
      profile = {
        uid,
        name: String(d.name || ''),
        biz: String(d.biz || ''),
        ph: String(d.ph || ''),
        email: String(d.email || email),
        profileComplete: isAdmin ? true : Boolean(d.profileComplete),
        deductPersonalFromProfit: d.deductPersonalFromProfit !== false,
      };
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, userPath);
  }

  // Read users/{uid}/meta/sub; only create a one-time trial doc when !isAdmin && trialDays > 0
  const subPath = `users/${uid}/meta/sub`;
  const subRef = doc(db, 'users', uid, 'meta', 'sub');
  let sub: UserSubscription | null = null;
  try {
    const subSnap = await getDoc(subRef);
    if (!subSnap.exists()) {
      const days = Math.max(0, Math.min(90, Math.round(Number.isFinite(params.trialDays) ? params.trialDays : 0)));
      if (!isAdmin && days > 0) {
        const expiryMs = Date.now() + days * 24 * 60 * 60 * 1000;
        await setDoc(subRef, {
          uid,
          status: 'trial',
          expiry: Timestamp.fromMillis(expiryMs),
          trialUsed: true,
          updatedAt: serverTimestamp(),
          updatedBy: uid,
        });
        sub = {
          uid,
          status: 'trial',
          expiryMs,
          trialUsed: true,
          updatedBy: uid,
        };
      }
    } else {
      const s = subSnap.data();
      sub = {
        uid,
        status: s.status as SubStatus,
        expiryMs: toMs(s.expiry),
        trialUsed: Boolean(s.trialUsed),
        updatedBy: String(s.updatedBy || uid),
      };
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, subPath);
  }

  return { profile: profile!, sub };
}

export async function updateUserProfile(
  uid: string,
  updates: Partial<
    Pick<
      UserProfile,
      'name' | 'biz' | 'ph' | 'email' | 'profileComplete' | 'deductPersonalFromProfit'
    >
  >,
): Promise<void> {
  const path = `users/${uid}`;
  try {
    const payload: Record<string, unknown> = { updatedAt: serverTimestamp() };
    if (updates.name !== undefined) payload.name = updates.name.trim().slice(0, 100) || 'ব্যবহারকারী';
    if (updates.biz !== undefined) payload.biz = updates.biz.trim().slice(0, 120) || 'আমার ব্যবসা';
    if (updates.ph !== undefined) payload.ph = updates.ph.trim().slice(0, 20);
    if (updates.email !== undefined) payload.email = updates.email.trim().slice(0, 150);
    if (updates.profileComplete !== undefined) payload.profileComplete = Boolean(updates.profileComplete);
    if (typeof updates.deductPersonalFromProfit === 'boolean') {
      payload.deductPersonalFromProfit = updates.deductPersonalFromProfit;
    }

    await updateDoc(doc(db, 'users', uid), payload);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export function subscribeUserData(
  uid: string,
  callbacks: {
    onProfile: (p: UserProfile) => void;
    onSub: (s: UserSubscription | null) => void;
    onData: (updater: (prev: AppData) => AppData) => void;
    onError: (err: Error) => void;
  },
): () => void {
  const unsubs: Unsubscribe[] = [];

  unsubs.push(
    onSnapshot(
      doc(db, 'users', uid),
      (snap) => {
        if (snap.exists()) {
          const d = snap.data();
          callbacks.onProfile({
            uid,
            name: String(d.name || ''),
            biz: String(d.biz || ''),
            ph: String(d.ph || ''),
            email: String(d.email || ''),
            profileComplete: Boolean(d.profileComplete),
            deductPersonalFromProfit: d.deductPersonalFromProfit !== false,
          });
        }
      },
      (err) => {
        try {
          handleFirestoreError(err, OperationType.GET, `users/${uid}`);
        } catch (e) {
          callbacks.onError(e as Error);
        }
      },
    ),
  );

  unsubs.push(
    onSnapshot(
      doc(db, 'users', uid, 'meta', 'sub'),
      (snap) => {
        if (!snap.exists()) {
          callbacks.onSub(null);
          return;
        }
        const s = snap.data();
        callbacks.onSub({
          uid,
          status: s.status as SubStatus,
          expiryMs: toMs(s.expiry),
          trialUsed: Boolean(s.trialUsed),
          updatedBy: String(s.updatedBy || uid),
        });
      },
      (err) => {
        try {
          handleFirestoreError(err, OperationType.GET, `users/${uid}/meta/sub`);
        } catch (e) {
          callbacks.onError(e as Error);
        }
      },
    ),
  );

  const txQuery = query(
    collection(db, 'users', uid, 'transactions'),
    orderBy('createdAt', 'asc'),
    limit(1000),
  );
  unsubs.push(
    onSnapshot(
      txQuery,
      (snap) => {
        const tx: Transaction[] = snap.docs.map((docSnap) => {
          const d = docSnap.data();
          return {
            id: docSnap.id,
            type: d.type === 'expense' ? 'expense' : 'income',
            amt: Number(d.amt) || 0,
            note: String(d.note || ''),
            ...(d.cat ? { cat: String(d.cat) } : {}),
            ...(typeof d.personal === 'boolean' ? { personal: d.personal } : {}),
            ...(d.info ? { info: String(d.info) } : {}),
            date: String(d.date || ''),
            ...(d.pid ? { pid: String(d.pid) } : {}),
            ...(d.q !== undefined ? { q: Number(d.q) } : {}),
            ...(d.k ? { k: String(d.k) } : {}),
            ...(d.source === 'manual' || d.source === 'legacy' ? { source: d.source } : {}),
            ...(typeof d.migrated === 'boolean' ? { migrated: d.migrated } : {}),
          };
        });
        callbacks.onData((prev) => ({ ...prev, tx }));
      },
      (err) => {
        try {
          handleFirestoreError(err, OperationType.LIST, `users/${uid}/transactions`);
        } catch (e) {
          callbacks.onError(e as Error);
        }
      },
    ),
  );

  const prodQuery = query(collection(db, 'users', uid, 'products'), limit(500));
  unsubs.push(
    onSnapshot(
      prodQuery,
      (snap) => {
        const prods: Product[] = snap.docs.map((docSnap) => {
          const d = docSnap.data();
          return {
            id: docSnap.id,
            name: String(d.name || ''),
            qty: Number(d.qty) || 0,
            price: Number(d.price) || 0,
            cost: Number(d.cost) || 0,
            ...(typeof d.costUnknown === 'boolean' ? { costUnknown: d.costUnknown } : {}),
            ...(typeof d.lowStockThreshold === 'number'
              ? { lowStockThreshold: d.lowStockThreshold }
              : {}),
          };
        });
        callbacks.onData((prev) => ({ ...prev, prods }));
      },
      (err) => {
        try {
          handleFirestoreError(err, OperationType.LIST, `users/${uid}/products`);
        } catch (e) {
          callbacks.onError(e as Error);
        }
      },
    ),
  );

  const purchaseQuery = query(
    collection(db, 'users', uid, 'purchases'),
    orderBy('createdAt', 'asc'),
    limit(1000),
  );
  unsubs.push(
    onSnapshot(
      purchaseQuery,
      (snap) => {
        const purchases: Purchase[] = snap.docs.map((docSnap) => {
          const d = docSnap.data();
          return {
            id: docSnap.id,
            productId: String(d.productId || ''),
            productName: String(d.productName || ''),
            qty: Number(d.qty) || 0,
            unitCost: Number(d.unitCost) || 0,
            totalCost: Number(d.totalCost) || 0,
            date: String(d.date || ''),
            ...(d.supplier ? { supplier: String(d.supplier) } : {}),
            paidNow: Number(d.paidNow) || 0,
            ...(d.debtId ? { debtId: String(d.debtId) } : {}),
            ...(typeof d.sellingPrice === 'number' ? { sellingPrice: d.sellingPrice } : {}),
            ...(d.migratedFromTxId ? { migratedFromTxId: String(d.migratedFromTxId) } : {}),
          };
        });
        callbacks.onData((prev) => ({ ...prev, purchases }));
      },
      (err) => {
        try {
          handleFirestoreError(err, OperationType.LIST, `users/${uid}/purchases`);
        } catch (e) {
          callbacks.onError(e as Error);
        }
      },
    ),
  );

  const saleQuery = query(
    collection(db, 'users', uid, 'sales'),
    orderBy('createdAt', 'asc'),
    limit(1000),
  );
  unsubs.push(
    onSnapshot(
      saleQuery,
      (snap) => {
        const sales: Sale[] = snap.docs.map((docSnap) => {
          const d = docSnap.data();
          return {
            id: docSnap.id,
            productId: String(d.productId || ''),
            productName: String(d.productName || ''),
            qty: Number(d.qty) || 0,
            unitPrice: Number(d.unitPrice) || 0,
            total: Number(d.total) || 0,
            cogsPerUnit: typeof d.cogsPerUnit === 'number' ? d.cogsPerUnit : null,
            totalCogs: typeof d.totalCogs === 'number' ? d.totalCogs : null,
            costUnknown: Boolean(d.costUnknown),
            date: String(d.date || ''),
            ...(d.customer ? { customer: String(d.customer) } : {}),
            paidNow: Number(d.paidNow) || 0,
            collections: Array.isArray(d.collections)
              ? d.collections.map((c: Record<string, unknown>) => ({
                  id: String(c.id || makeId()),
                  a: Number(c.a) || 0,
                  date: String(c.date || ''),
                }))
              : [],
            ...(d.debtId ? { debtId: String(d.debtId) } : {}),
            ...(d.migratedFromTxId ? { migratedFromTxId: String(d.migratedFromTxId) } : {}),
          };
        });
        callbacks.onData((prev) => ({ ...prev, sales }));
      },
      (err) => {
        try {
          handleFirestoreError(err, OperationType.LIST, `users/${uid}/sales`);
        } catch (e) {
          callbacks.onError(e as Error);
        }
      },
    ),
  );

  const debtQuery = query(
    collection(db, 'users', uid, 'debts'),
    orderBy('createdAt', 'asc'),
    limit(500),
  );
  unsubs.push(
    onSnapshot(
      debtQuery,
      (snap) => {
        const debts: Debt[] = snap.docs.map((docSnap) => {
          const d = docSnap.data();
          return {
            id: docSnap.id,
            kind: d.kind === 'pay' ? 'pay' : 'receive',
            ...(d.debtType ? { debtType: String(d.debtType) as DebtType } : {}),
            person: String(d.person || ''),
            amt: Number(d.amt) || 0,
            paid: Number(d.paid) || 0,
            note: String(d.note || ''),
            date: String(d.date || ''),
            phone: String(d.phone || ''),
            photo: String(d.photo || ''),
            pays: Array.isArray(d.pays) ? d.pays : [],
            ...(d.saleId ? { saleId: String(d.saleId) } : {}),
            ...(d.purchaseId ? { purchaseId: String(d.purchaseId) } : {}),
            ...(d.cat ? { cat: String(d.cat) } : {}),
          };
        });
        callbacks.onData((prev) => ({ ...prev, debts }));
      },
      (err) => {
        try {
          handleFirestoreError(err, OperationType.LIST, `users/${uid}/debts`);
        } catch (e) {
          callbacks.onError(e as Error);
        }
      },
    ),
  );

  return () => {
    unsubs.forEach((u) => u());
  };
}

export async function addTransactionDoc(uid: string, tx: Transaction): Promise<void> {
  const id = sanitizeId(tx.id);
  const path = `users/${uid}/transactions/${id}`;
  try {
    const payload: Record<string, unknown> = {
      id,
      uid,
      type: tx.type,
      amt: Math.max(0, Number(tx.amt) || 0),
      note: String(tx.note || '').slice(0, 300),
      date: String(tx.date).slice(0, 20),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    if (tx.cat) payload.cat = String(tx.cat).slice(0, 40);
    if (typeof tx.personal === 'boolean') payload.personal = tx.personal;
    if (tx.info) payload.info = String(tx.info).slice(0, 300);
    if (tx.pid) payload.pid = String(tx.pid).slice(0, 128);
    if (tx.q !== undefined) payload.q = Math.max(0, Number(tx.q) || 0);
    if (tx.k) payload.k = String(tx.k).slice(0, 20);
    if (tx.source) payload.source = tx.source;
    if (typeof tx.migrated === 'boolean') payload.migrated = tx.migrated;

    await setDoc(doc(db, 'users', uid, 'transactions', id), payload);
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function updateTransactionDoc(
  uid: string,
  txId: string,
  updates: { amt: number; note: string; cat?: string; personal?: boolean; date?: string },
): Promise<void> {
  const path = `users/${uid}/transactions/${txId}`;
  try {
    const payload: Record<string, unknown> = {
      amt: Math.max(0, Number(updates.amt) || 0),
      note: String(updates.note || '').slice(0, 300),
      updatedAt: serverTimestamp(),
    };
    if (updates.cat) {
      payload.cat = String(updates.cat).slice(0, 40);
    }
    if (typeof updates.personal === 'boolean') {
      payload.personal = updates.personal;
    }
    if (updates.date && /^\d{4}-\d{2}-\d{2}$/.test(updates.date)) {
      payload.date = updates.date;
    }
    await updateDoc(doc(db, 'users', uid, 'transactions', txId), payload);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function deleteTransactionDoc(uid: string, txId: string): Promise<void> {
  const path = `users/${uid}/transactions/${txId}`;
  try {
    await deleteDoc(doc(db, 'users', uid, 'transactions', txId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

function buildProductPayload(uid: string, prod: Product, isNew: boolean): Record<string, unknown> {
  const id = sanitizeId(prod.id);
  const base: Record<string, unknown> = {
    name: prod.name.trim().slice(0, 150),
    qty: Math.max(0, Number(prod.qty) || 0),
    price: Math.max(0, Number(prod.price) || 0),
    cost: Math.max(0, Number(prod.cost) || 0),
    costUnknown: Boolean(prod.costUnknown),
    updatedAt: serverTimestamp(),
  };
  if (typeof prod.lowStockThreshold === 'number' && prod.lowStockThreshold >= 0) {
    base.lowStockThreshold = prod.lowStockThreshold;
  }
  if (isNew) {
    base.id = id;
    base.uid = uid;
    base.createdAt = serverTimestamp();
  }
  return base;
}

export async function upsertProductDoc(
  uid: string,
  prod: Product,
  isNew: boolean,
): Promise<void> {
  const id = sanitizeId(prod.id);
  const path = `users/${uid}/products/${id}`;
  try {
    const ref = doc(db, 'users', uid, 'products', id);
    const payload = buildProductPayload(uid, prod, isNew);
    if (isNew) {
      await setDoc(ref, payload);
    } else {
      await updateDoc(ref, payload);
    }
  } catch (error) {
    handleFirestoreError(error, isNew ? OperationType.CREATE : OperationType.UPDATE, path);
  }
}

export async function deleteProductDoc(uid: string, prodId: string): Promise<void> {
  const path = `users/${uid}/products/${prodId}`;
  try {
    await deleteDoc(doc(db, 'users', uid, 'products', prodId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

function buildPurchasePayload(uid: string, p: Purchase, isNew: boolean): Record<string, unknown> {
  const id = sanitizeId(p.id);
  const base: Record<string, unknown> = {
    productId: String(p.productId).slice(0, 128),
    productName: String(p.productName).trim().slice(0, 150) || 'পণ্য',
    qty: Math.max(0.01, Number(p.qty) || 1),
    unitCost: Math.max(0, Number(p.unitCost) || 0),
    totalCost: Math.max(0, Number(p.totalCost) || 0),
    date: String(p.date).slice(0, 20),
    paidNow: Math.min(Math.max(0, Number(p.totalCost) || 0), Math.max(0, Number(p.paidNow) || 0)),
    updatedAt: serverTimestamp(),
  };
  if (p.supplier && p.supplier.trim()) base.supplier = p.supplier.trim().slice(0, 120);
  if (p.debtId) base.debtId = String(p.debtId).slice(0, 128);
  if (typeof p.sellingPrice === 'number' && p.sellingPrice >= 0) {
    base.sellingPrice = p.sellingPrice;
  }
  if (p.migratedFromTxId) base.migratedFromTxId = String(p.migratedFromTxId).slice(0, 128);
  if (isNew) {
    base.id = id;
    base.uid = uid;
    base.createdAt = serverTimestamp();
  }
  return base;
}

export async function upsertPurchaseDoc(uid: string, purchase: Purchase, isNew: boolean): Promise<void> {
  const id = sanitizeId(purchase.id);
  const path = `users/${uid}/purchases/${id}`;
  try {
    const ref = doc(db, 'users', uid, 'purchases', id);
    const payload = buildPurchasePayload(uid, purchase, isNew);
    if (isNew) await setDoc(ref, payload);
    else await updateDoc(ref, payload);
  } catch (error) {
    handleFirestoreError(error, isNew ? OperationType.CREATE : OperationType.UPDATE, path);
  }
}

export async function deletePurchaseDoc(uid: string, purchaseId: string): Promise<void> {
  const path = `users/${uid}/purchases/${purchaseId}`;
  try {
    await deleteDoc(doc(db, 'users', uid, 'purchases', purchaseId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

function buildSalePayload(uid: string, s: Sale, isNew: boolean): Record<string, unknown> {
  const id = sanitizeId(s.id);
  const cleanCollections = (s.collections || []).slice(0, 200).map((c) => ({
    id: sanitizeId(c.id || makeId()),
    a: Math.max(0, Number(c.a) || 0),
    date: String(c.date || s.date).slice(0, 20),
  }));
  const base: Record<string, unknown> = {
    productId: String(s.productId).slice(0, 128),
    productName: String(s.productName).trim().slice(0, 150) || 'পণ্য',
    qty: Math.max(0.01, Number(s.qty) || 1),
    unitPrice: Math.max(0, Number(s.unitPrice) || 0),
    total: Math.max(0, Number(s.total) || 0),
    costUnknown: Boolean(s.costUnknown),
    date: String(s.date).slice(0, 20),
    paidNow: Math.min(Math.max(0, Number(s.total) || 0), Math.max(0, Number(s.paidNow) || 0)),
    collections: cleanCollections,
    updatedAt: serverTimestamp(),
  };
  if (typeof s.cogsPerUnit === 'number' && !s.costUnknown) {
    base.cogsPerUnit = Math.max(0, s.cogsPerUnit);
  } else {
    base.cogsPerUnit = null;
  }
  if (typeof s.totalCogs === 'number' && !s.costUnknown) {
    base.totalCogs = Math.max(0, s.totalCogs);
  } else {
    base.totalCogs = null;
  }
  if (s.customer && s.customer.trim()) base.customer = s.customer.trim().slice(0, 120);
  if (s.debtId) base.debtId = String(s.debtId).slice(0, 128);
  if (s.migratedFromTxId) base.migratedFromTxId = String(s.migratedFromTxId).slice(0, 128);
  if (isNew) {
    base.id = id;
    base.uid = uid;
    base.createdAt = serverTimestamp();
  }
  return base;
}

export async function upsertSaleDoc(uid: string, sale: Sale, isNew: boolean): Promise<void> {
  const id = sanitizeId(sale.id);
  const path = `users/${uid}/sales/${id}`;
  try {
    const ref = doc(db, 'users', uid, 'sales', id);
    const payload = buildSalePayload(uid, sale, isNew);
    if (isNew) await setDoc(ref, payload);
    else await updateDoc(ref, payload);
  } catch (error) {
    handleFirestoreError(error, isNew ? OperationType.CREATE : OperationType.UPDATE, path);
  }
}

export async function deleteSaleDoc(uid: string, saleId: string): Promise<void> {
  const path = `users/${uid}/sales/${saleId}`;
  try {
    await deleteDoc(doc(db, 'users', uid, 'sales', saleId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

function buildDebtBaseFields(debt: Debt): Record<string, unknown> {
  const cleanPays = (debt.pays || []).slice(0, 200).map((p) => ({
    id: sanitizeId(p.id || makeId()),
    a: Number(p.a) || 0,
    date: String(p.date || '').slice(0, 20),
  }));

  const fields: Record<string, unknown> = {
    kind: debt.kind,
    person: debt.person.trim().slice(0, 120),
    amt: Math.max(0, Number(debt.amt) || 0),
    paid: Math.min(Math.max(0, Number(debt.amt) || 0), Math.max(0, Number(debt.paid) || 0)),
    note: String(debt.note || '').slice(0, 300),
    date: String(debt.date).slice(0, 20),
    phone: String(debt.phone || '').slice(0, 20),
    photo: String(debt.photo || '').slice(0, 120000),
    pays: cleanPays,
    updatedAt: serverTimestamp(),
  };
  if (debt.debtType) fields.debtType = debt.debtType;
  if (debt.saleId) fields.saleId = String(debt.saleId).slice(0, 128);
  if (debt.purchaseId) fields.purchaseId = String(debt.purchaseId).slice(0, 128);
  if (debt.cat) fields.cat = String(debt.cat).slice(0, 40);
  return fields;
}

export async function upsertDebtDoc(uid: string, debt: Debt, isNew: boolean): Promise<void> {
  const id = sanitizeId(debt.id);
  const path = `users/${uid}/debts/${id}`;
  try {
    const ref = doc(db, 'users', uid, 'debts', id);
    const baseFields = buildDebtBaseFields(debt);

    if (isNew) {
      await setDoc(ref, {
        id,
        uid,
        ...baseFields,
        createdAt: serverTimestamp(),
      });
    } else {
      await updateDoc(ref, baseFields);
    }
  } catch (error) {
    handleFirestoreError(error, isNew ? OperationType.CREATE : OperationType.UPDATE, path);
  }
}

export async function deleteDebtDoc(uid: string, debtId: string): Promise<void> {
  const path = `users/${uid}/debts/${debtId}`;
  try {
    await deleteDoc(doc(db, 'users', uid, 'debts', debtId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function commitAtomicBatch(
  uid: string,
  ops: Array<
    | { kind: 'setProduct'; data: Product; isNew: boolean }
    | { kind: 'setPurchase'; data: Purchase; isNew: boolean }
    | { kind: 'deletePurchase'; id: string }
    | { kind: 'setSale'; data: Sale; isNew: boolean }
    | { kind: 'deleteSale'; id: string }
    | { kind: 'setDebt'; data: Debt; isNew: boolean }
    | { kind: 'deleteDebt'; id: string }
    | { kind: 'deleteTx'; id: string }
    | { kind: 'setTx'; data: Transaction; isNew: boolean }
  >,
): Promise<void> {
  for (let i = 0; i < ops.length; i += 400) {
    const batch = writeBatch(db);
    for (const op of ops.slice(i, i + 400)) {
      if (op.kind === 'setProduct') {
        const id = sanitizeId(op.data.id);
        const ref = doc(db, 'users', uid, 'products', id);
        const payload = buildProductPayload(uid, op.data, op.isNew);
        if (op.isNew) batch.set(ref, payload);
        else batch.update(ref, payload);
      } else if (op.kind === 'setPurchase') {
        const id = sanitizeId(op.data.id);
        const ref = doc(db, 'users', uid, 'purchases', id);
        const payload = buildPurchasePayload(uid, op.data, op.isNew);
        if (op.isNew) batch.set(ref, payload);
        else batch.update(ref, payload);
      } else if (op.kind === 'deletePurchase') {
        batch.delete(doc(db, 'users', uid, 'purchases', sanitizeId(op.id)));
      } else if (op.kind === 'setSale') {
        const id = sanitizeId(op.data.id);
        const ref = doc(db, 'users', uid, 'sales', id);
        const payload = buildSalePayload(uid, op.data, op.isNew);
        if (op.isNew) batch.set(ref, payload);
        else batch.update(ref, payload);
      } else if (op.kind === 'deleteSale') {
        batch.delete(doc(db, 'users', uid, 'sales', sanitizeId(op.id)));
      } else if (op.kind === 'setDebt') {
        const id = sanitizeId(op.data.id);
        const ref = doc(db, 'users', uid, 'debts', id);
        const fields = buildDebtBaseFields(op.data);
        if (op.isNew) batch.set(ref, { id, uid, ...fields, createdAt: serverTimestamp() });
        else batch.update(ref, fields);
      } else if (op.kind === 'deleteDebt') {
        batch.delete(doc(db, 'users', uid, 'debts', sanitizeId(op.id)));
      } else if (op.kind === 'deleteTx') {
        batch.delete(doc(db, 'users', uid, 'transactions', sanitizeId(op.id)));
      } else if (op.kind === 'setTx') {
        const id = sanitizeId(op.data.id);
        const ref = doc(db, 'users', uid, 'transactions', id);
        const payload: Record<string, unknown> = {
          id,
          uid,
          type: op.data.type,
          amt: Math.max(0, Number(op.data.amt) || 0),
          note: String(op.data.note || '').slice(0, 300),
          date: String(op.data.date).slice(0, 20),
          updatedAt: serverTimestamp(),
        };
        if (op.isNew) payload.createdAt = serverTimestamp();
        if (op.data.cat) payload.cat = String(op.data.cat).slice(0, 40);
        if (typeof op.data.personal === 'boolean') payload.personal = op.data.personal;
        if (op.data.info) payload.info = String(op.data.info).slice(0, 300);
        if (op.data.pid) payload.pid = String(op.data.pid).slice(0, 128);
        if (op.data.q !== undefined) payload.q = Math.max(0, Number(op.data.q) || 0);
        if (op.data.k) payload.k = String(op.data.k).slice(0, 20);
        if (op.data.source) payload.source = op.data.source;
        if (typeof op.data.migrated === 'boolean') payload.migrated = op.data.migrated;
        batch.set(ref, payload);
      }
    }
    try {
      await batch.commit();
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, `users/${uid}/batch`);
    }
  }
}

export async function fetchCachedAdvice(
  uid: string,
  adviceId: string,
): Promise<CachedAiAdvice | null> {
  const id = sanitizeId(adviceId);
  try {
    const snap = await getDoc(doc(db, 'users', uid, 'advice', id));
    if (!snap.exists()) return null;
    const d = snap.data();
    const tips = Array.isArray(d.tips)
      ? d.tips.map((x) => String(x || '').trim()).filter(Boolean)
      : [];
    if (tips.length === 0) return null;
    return {
      id: snap.id,
      uid: String(d.uid || uid),
      periodKey: String(d.periodKey || ''),
      tips,
      createdAtMs: toMs(d.createdAt),
    };
  } catch {
    return null;
  }
}

export async function saveCachedAdvice(
  uid: string,
  adviceId: string,
  periodKey: string,
  tips: string[],
): Promise<void> {
  const id = sanitizeId(adviceId);
  const path = `users/${uid}/advice/${id}`;
  const cleanTips = tips
    .map((x) => String(x || '').trim().slice(0, 450))
    .filter(Boolean)
    .slice(0, 10);
  if (cleanTips.length === 0) return;

  try {
    await setDoc(doc(db, 'users', uid, 'advice', id), {
      id,
      uid,
      periodKey: String(periodKey || id).slice(0, 120),
      tips: cleanTips,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export function subscribeUserNotes(
  uid: string,
  onNotes: (notes: NoteItem[]) => void,
  onError?: (e: Error) => void,
): Unsubscribe {
  const q = query(
    collection(db, 'users', uid, 'notes'),
    orderBy('updatedAt', 'desc'),
    limit(200),
  );
  return onSnapshot(
    q,
    (snap) => {
      const items: NoteItem[] = snap.docs
        .map((docSnap) => {
          const d = docSnap.data();
          return {
            id: docSnap.id,
            title: String(d.title || ''),
            text: String(d.text || ''),
            pinned: Boolean(d.pinned),
            createdAtMs: toMs(d.createdAt) || Date.now(),
            updatedAtMs: toMs(d.updatedAt) || toMs(d.createdAt) || Date.now(),
          };
        })
        .sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || b.updatedAtMs - a.updatedAtMs);
      onNotes(items);
    },
    (err) => {
      try {
        handleFirestoreError(err, OperationType.LIST, `users/${uid}/notes`);
      } catch (e) {
        onError?.(e as Error);
      }
    },
  );
}

export async function upsertNoteDoc(
  uid: string,
  note: { id?: string; title: string; text: string; pinned?: boolean },
  isNew: boolean,
): Promise<string> {
  const id = sanitizeId(note.id || makeId());
  const path = `users/${uid}/notes/${id}`;
  const cleanTitle = String(note.title || '').trim().slice(0, 150);
  const cleanText = String(note.text || '').trim().slice(0, 4000);
  if (!cleanTitle && !cleanText) {
    throw new Error('NOTE_EMPTY');
  }
  try {
    const ref = doc(db, 'users', uid, 'notes', id);
    if (isNew) {
      await setDoc(ref, {
        id,
        uid,
        title: cleanTitle,
        text: cleanText,
        pinned: Boolean(note.pinned),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(ref, {
        title: cleanTitle,
        text: cleanText,
        pinned: Boolean(note.pinned),
        updatedAt: serverTimestamp(),
      });
    }
    return id;
  } catch (error) {
    handleFirestoreError(error, isNew ? OperationType.CREATE : OperationType.UPDATE, path);
  }
}

export async function deleteNoteDoc(uid: string, noteId: string): Promise<void> {
  const id = sanitizeId(noteId);
  const path = `users/${uid}/notes/${id}`;
  try {
    await deleteDoc(doc(db, 'users', uid, 'notes', id));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function clearUserBookkeepingData(uid: string): Promise<void> {
  const subcollections = [
    'transactions',
    'products',
    'purchases',
    'sales',
    'debts',
    'advice',
    'notes',
    'product_aliases',
    'product_stats',
  ] as const;
  for (const sub of subcollections) {
    const path = `users/${uid}/${sub}`;
    try {
      const snap = await getDocs(collection(db, 'users', uid, sub));
      const docs = snap.docs;
      for (let i = 0; i < docs.length; i += 400) {
        const batch = writeBatch(db);
        docs.slice(i, i + 400).forEach((d) => batch.delete(d.ref));
        await batch.commit();
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, path);
    }
  }
  await clearAllUserRulesOnly(uid);
}

async function clearAllUserRulesOnly(uid: string): Promise<void> {
  try {
    const snap = await getDocs(query(collection(db, 'user_item_rules'), where('uid', '==', uid), limit(500)));
    const docs = snap.docs;
    for (let i = 0; i < docs.length; i += 400) {
      const batch = writeBatch(db);
      docs.slice(i, i + 400).forEach((d) => batch.delete(d.ref));
      await batch.commit();
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `user_item_rules?uid=${uid}`);
  }
}

export async function importLegacyBackupToFirestore(
  uid: string,
  legacyDb: {
    tx?: unknown[];
    prods?: unknown[];
    debts?: unknown[];
    purchases?: unknown[];
    sales?: unknown[];
    notes?: unknown[];
  },
): Promise<void> {
  await clearUserBookkeepingData(uid);

  const pidMap = new Map<string, string>();
  const rawProds = Array.isArray(legacyDb.prods) ? legacyDb.prods : [];
  const rawTx = Array.isArray(legacyDb.tx) ? legacyDb.tx : [];
  const rawDebts = Array.isArray(legacyDb.debts) ? legacyDb.debts : [];
  const rawPurchases = Array.isArray(legacyDb.purchases) ? legacyDb.purchases : [];
  const rawSales = Array.isArray(legacyDb.sales) ? legacyDb.sales : [];
  const rawNotes = Array.isArray(legacyDb.notes) ? legacyDb.notes : [];

  const ops: Array<{ ref: ReturnType<typeof doc>; data: Record<string, unknown> }> = [];

  for (const item of rawProds) {
    const p = item as Record<string, unknown>;
    const oldId = String(p.id || makeId());
    const newId = sanitizeId(oldId);
    pidMap.set(oldId, newId);
    ops.push({
      ref: doc(db, 'users', uid, 'products', newId),
      data: {
        id: newId,
        uid,
        name: String(p.name || 'পণ্য').trim().slice(0, 150) || 'পণ্য',
        qty: Math.max(0, Number(p.qty) || 0),
        price: Math.max(0, Number(p.price) || 0),
        cost: Math.max(0, Number(p.cost) || 0),
        costUnknown: Boolean(p.costUnknown),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      },
    });
  }

  for (const item of rawPurchases) {
    const pur = item as Record<string, unknown>;
    const newId = sanitizeId(String(pur.id || makeId()));
    const mappedPid = pidMap.get(String(pur.productId || '')) || sanitizeId(String(pur.productId || makeId()));
    const rawDate = String(pur.date || new Date().toISOString().slice(0, 10));
    const safeDate = /^\d{4}-\d{2}-\d{2}$/.test(rawDate)
      ? rawDate
      : new Date().toISOString().slice(0, 10);
    const qty = Math.max(0.01, Number(pur.qty) || 1);
    const totalCost = Math.max(0, Number(pur.totalCost) || 0);
    const payload: Record<string, unknown> = {
      id: newId,
      uid,
      productId: mappedPid,
      productName: String(pur.productName || 'পণ্য').trim().slice(0, 150) || 'পণ্য',
      qty,
      unitCost: Math.max(0, Number(pur.unitCost) || 0),
      totalCost,
      date: safeDate,
      paidNow: Math.min(totalCost, Math.max(0, Number(pur.paidNow) ?? totalCost)),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    if (pur.supplier) payload.supplier = String(pur.supplier).slice(0, 120);
    if (pur.debtId) payload.debtId = sanitizeId(String(pur.debtId));
    if (typeof pur.sellingPrice === 'number') payload.sellingPrice = pur.sellingPrice;
    ops.push({ ref: doc(db, 'users', uid, 'purchases', newId), data: payload });
  }

  for (const item of rawSales) {
    const s = item as Record<string, unknown>;
    const newId = sanitizeId(String(s.id || makeId()));
    const mappedPid = pidMap.get(String(s.productId || '')) || sanitizeId(String(s.productId || makeId()));
    const rawDate = String(s.date || new Date().toISOString().slice(0, 10));
    const safeDate = /^\d{4}-\d{2}-\d{2}$/.test(rawDate)
      ? rawDate
      : new Date().toISOString().slice(0, 10);
    const total = Math.max(0, Number(s.total) || 0);
    const payload: Record<string, unknown> = {
      id: newId,
      uid,
      productId: mappedPid,
      productName: String(s.productName || 'পণ্য').trim().slice(0, 150) || 'পণ্য',
      qty: Math.max(0.01, Number(s.qty) || 1),
      unitPrice: Math.max(0, Number(s.unitPrice) || 0),
      total,
      cogsPerUnit: typeof s.cogsPerUnit === 'number' ? s.cogsPerUnit : null,
      totalCogs: typeof s.totalCogs === 'number' ? s.totalCogs : null,
      costUnknown: Boolean(s.costUnknown),
      date: safeDate,
      paidNow: Math.min(total, Math.max(0, Number(s.paidNow) || 0)),
      collections: Array.isArray(s.collections)
        ? s.collections.slice(0, 200).map((c: unknown) => {
            const cc = c as Record<string, unknown>;
            return {
              id: sanitizeId(String(cc.id || makeId())),
              a: Math.max(0, Number(cc.a) || 0),
              date: String(cc.date || safeDate).slice(0, 20),
            };
          })
        : [],
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    if (s.customer) payload.customer = String(s.customer).slice(0, 120);
    if (s.debtId) payload.debtId = sanitizeId(String(s.debtId));
    ops.push({ ref: doc(db, 'users', uid, 'sales', newId), data: payload });
  }

  for (const item of rawTx) {
    const x = item as Record<string, unknown>;
    const newId = sanitizeId(String(x.id || makeId()));
    const mappedPid = x.pid ? pidMap.get(String(x.pid)) || sanitizeId(String(x.pid)) : undefined;
    const rawDate = String(x.date || new Date().toISOString().slice(0, 10));
    const safeDate = /^\d{4}-\d{2}-\d{2}$/.test(rawDate)
      ? rawDate
      : new Date().toISOString().slice(0, 10);

    const payload: Record<string, unknown> = {
      id: newId,
      uid,
      type: x.type === 'expense' ? 'expense' : 'income',
      amt: Math.max(0, Number(x.amt) || 0),
      note: String(x.note || '').slice(0, 300),
      date: safeDate,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    if (x.cat) payload.cat = String(x.cat).slice(0, 40);
    if (typeof x.personal === 'boolean') payload.personal = x.personal;
    if (x.info) payload.info = String(x.info).slice(0, 300);
    if (mappedPid) payload.pid = mappedPid;
    if (x.q !== undefined) payload.q = Math.max(0, Number(x.q) || 0);
    if (x.k) payload.k = String(x.k).slice(0, 20);
    ops.push({ ref: doc(db, 'users', uid, 'transactions', newId), data: payload });
  }

  for (const item of rawDebts) {
    const d = item as Record<string, unknown>;
    const newId = sanitizeId(String(d.id || makeId()));
    const amt = Math.max(0, Number(d.amt) || 0);
    const paid = Math.min(amt, Math.max(0, Number(d.paid) || 0));
    const rawDate = String(d.date || new Date().toISOString().slice(0, 10));
    const safeDate = /^\d{4}-\d{2}-\d{2}$/.test(rawDate)
      ? rawDate
      : new Date().toISOString().slice(0, 10);
    const pays = Array.isArray(d.pays)
      ? d.pays
          .slice(0, 200)
          .map((p: unknown) => {
            const pp = p as Record<string, unknown>;
            return {
              id: sanitizeId(String(pp.id || makeId())),
              a: Number(pp.a) || 0,
              date: String(pp.date || safeDate).slice(0, 20),
            };
          })
      : [];

    const debtPayload: Record<string, unknown> = {
      id: newId,
      uid,
      kind: d.kind === 'pay' ? 'pay' : 'receive',
      person: String(d.person || 'নাম নেই').trim().slice(0, 120) || 'নাম নেই',
      amt,
      paid,
      note: String(d.note || '').slice(0, 300),
      date: safeDate,
      phone: String(d.phone || '').slice(0, 20),
      photo: String(d.photo || '').slice(0, 120000),
      pays,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    if (d.debtType) debtPayload.debtType = String(d.debtType);
    if (d.saleId) debtPayload.saleId = sanitizeId(String(d.saleId));
    if (d.purchaseId) debtPayload.purchaseId = sanitizeId(String(d.purchaseId));
    if (d.cat) debtPayload.cat = String(d.cat).slice(0, 40);

    ops.push({
      ref: doc(db, 'users', uid, 'debts', newId),
      data: debtPayload,
    });
  }

  for (const item of rawNotes) {
    const n = item as Record<string, unknown>;
    const newId = sanitizeId(String(n.id || makeId()));
    const title = String(n.title || '').trim().slice(0, 150);
    const text = String(n.text || '').trim().slice(0, 4000);
    if (!title && !text) continue;
    ops.push({
      ref: doc(db, 'users', uid, 'notes', newId),
      data: {
        id: newId,
        uid,
        title,
        text,
        pinned: Boolean(n.pinned),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      },
    });
  }

  for (let i = 0; i < ops.length; i += 400) {
    const batch = writeBatch(db);
    ops.slice(i, i + 400).forEach((op) => batch.set(op.ref, op.data));
    try {
      await batch.commit();
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, `users/${uid}/backup_import`);
    }
  }
}

function mapPaymentDoc(id: string, v: Record<string, unknown>): PaymentRequest {
  return {
    id,
    uid: String(v.uid || ''),
    userEmail: String(v.userEmail || ''),
    userName: String(v.userName || ''),
    shopName: String(v.shopName || ''),
    userPhone: v.userPhone ? String(v.userPhone) : undefined,
    senderBkash: String(v.senderBkash || ''),
    trxId: String(v.trxId || ''),
    amount: Number(v.amount) || 0,
    plan: v.plan ? String(v.plan) : undefined,
    currentExpiryMs: typeof v.currentExpiryMs === 'number' ? v.currentExpiryMs : undefined,
    status: v.status as PaymentRequest['status'],
    adminNote: v.adminNote ? String(v.adminNote) : undefined,
    emailStatus:
      v.emailStatus === 'sending' || v.emailStatus === 'sent' || v.emailStatus === 'failed'
        ? v.emailStatus
        : undefined,
    emailError: v.emailError ? String(v.emailError) : undefined,
    emailSentAtMs: v.emailSentAt ? toMs(v.emailSentAt) : undefined,
    approvedAtMs: v.approvedAt ? toMs(v.approvedAt) : undefined,
    approvedBy: v.approvedBy ? String(v.approvedBy) : undefined,
    rejectedAtMs: v.rejectedAt ? toMs(v.rejectedAt) : undefined,
    createdAtMs: toMs(v.createdAt) || Date.now(),
  };
}

export async function submitPaymentRequest(params: {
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
}): Promise<string> {
  const id = sanitizeId(makeId());
  const path = `payments/${id}`;
  try {
    await setDoc(doc(db, 'payments', id), {
      id,
      uid: params.uid,
      userEmail: params.userEmail.slice(0, 150),
      userName: params.userName.slice(0, 100),
      shopName: params.shopName.slice(0, 120),
      userPhone: String(params.userPhone || '').trim().slice(0, 20),
      senderBkash: params.senderBkash.trim().slice(0, 20),
      trxId: params.trxId.trim().slice(0, 40),
      amount: Math.max(1, Number(params.amount) || 499),
      plan: String(params.plan || 'মাসিক প্ল্যান (৩০ দিন)').slice(0, 100),
      currentExpiryMs: Math.max(0, Number(params.currentExpiryMs) || 0),
      status: 'pending',
      emailStatus: 'sending',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return id;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function updatePaymentEmailStatus(
  paymentId: string,
  emailStatus: 'sent' | 'failed',
  emailError?: string,
): Promise<void> {
  try {
    const payload: Record<string, unknown> = {
      emailStatus,
      emailError: String(emailError || '').slice(0, 200),
      updatedAt: serverTimestamp(),
    };
    if (emailStatus === 'sent') {
      payload.emailSentAt = serverTimestamp();
    }
    await updateDoc(doc(db, 'payments', paymentId), payload);
  } catch {
    // Non-fatal: email status display should never crash user flow
  }
}

export function subscribeUserPayments(
  uid: string,
  onPayments: (items: PaymentRequest[]) => void,
): Unsubscribe {
  const q = query(
    collection(db, 'payments'),
    where('uid', '==', uid),
    limit(20),
  );
  return onSnapshot(
    q,
    (snap) => {
      const items = snap.docs
        .map((d) => mapPaymentDoc(d.id, d.data()))
        .sort((a, b) => b.createdAtMs - a.createdAtMs);
      onPayments(items);
    },
    (err) => {
      console.error('subscribeUserPayments error:', err);
    },
  );
}

// Admin operations
export function subscribeAllPayments(
  onPayments: (items: PaymentRequest[]) => void,
  onError: (e: Error) => void,
): Unsubscribe {
  const q = query(collection(db, 'payments'), limit(150));
  return onSnapshot(
    q,
    (snap) => {
      const items = snap.docs
        .map((d) => mapPaymentDoc(d.id, d.data()))
        .sort((a, b) => b.createdAtMs - a.createdAtMs);
      onPayments(items);
    },
    (err) => {
      try {
        handleFirestoreError(err, OperationType.LIST, 'payments');
      } catch (e) {
        onError(e as Error);
      }
    },
  );
}

export function subscribePendingPaymentCount(
  onCount: (count: number) => void,
): Unsubscribe {
  const q = query(
    collection(db, 'payments'),
    where('status', '==', 'pending'),
    limit(50),
  );
  return onSnapshot(
    q,
    (snap) => {
      onCount(snap.size);
    },
    () => {
      // ignore transient error
    },
  );
}

export function subscribePaymentById(
  paymentId: string,
  onPayment: (p: PaymentRequest | null) => void,
  onError: (e: Error) => void,
): Unsubscribe {
  return onSnapshot(
    doc(db, 'payments', paymentId),
    (snap) => {
      if (!snap.exists()) {
        onPayment(null);
        return;
      }
      onPayment(mapPaymentDoc(snap.id, snap.data()));
    },
    (err) => {
      onError(err);
    },
  );
}

export async function fetchUserSubAndPayments(targetUid: string): Promise<{
  profile: UserProfile | null;
  sub: UserSubscription | null;
  previousPayments: PaymentRequest[];
}> {
  let profile: UserProfile | null = null;
  let sub: UserSubscription | null = null;
  let previousPayments: PaymentRequest[] = [];

  try {
    const [pSnap, sSnap, paySnap] = await Promise.all([
      getDoc(doc(db, 'users', targetUid)),
      getDoc(doc(db, 'users', targetUid, 'meta', 'sub')),
      getDocs(query(collection(db, 'payments'), where('uid', '==', targetUid), limit(20))),
    ]);

    if (pSnap.exists()) {
      const d = pSnap.data();
      profile = {
        uid: targetUid,
        name: String(d.name || ''),
        biz: String(d.biz || ''),
        ph: String(d.ph || ''),
        email: String(d.email || ''),
        profileComplete: Boolean(d.profileComplete),
        deductPersonalFromProfit: d.deductPersonalFromProfit !== false,
      };
    }

    if (sSnap.exists()) {
      const s = sSnap.data();
      sub = {
        uid: targetUid,
        status: s.status as SubStatus,
        expiryMs: toMs(s.expiry),
        trialUsed: Boolean(s.trialUsed),
        updatedBy: String(s.updatedBy || ''),
      };
    }

    previousPayments = paySnap.docs
      .map((d) => mapPaymentDoc(d.id, d.data()))
      .sort((a, b) => b.createdAtMs - a.createdAtMs);
  } catch (err) {
    console.warn('fetchUserSubAndPayments warning:', err);
  }

  return { profile, sub, previousPayments };
}

export async function adminApprovePayment(
  payment: PaymentRequest,
  adminEmail: string,
): Promise<{ nextExpiryMs: number }> {
  const subRef = doc(db, 'users', payment.uid, 'meta', 'sub');
  const payRef = doc(db, 'payments', payment.id);
  const cleanAdminEmail = adminEmail.slice(0, 150);

  try {
    return await runTransaction(db, async (tx) => {
      const paySnap = await tx.get(payRef);
      const subSnap = await tx.get(subRef);

      if (!paySnap.exists()) {
        throw new Error('PAYMENT_NOT_FOUND');
      }
      const curStatus = String(paySnap.data().status || '');
      if (curStatus !== 'pending') {
        throw new Error(`ALREADY_PROCESSED:${curStatus}`);
      }

      const currentExpiryMs = subSnap.exists() ? toMs(subSnap.data().expiry) : 0;
      const nextExpiryMs = computeRenewedExpiryMs(currentExpiryMs, Date.now());

      tx.update(payRef, {
        status: 'approved',
        adminNote: 'অনুমোদিত',
        approvedAt: serverTimestamp(),
        approvedBy: cleanAdminEmail,
        updatedAt: serverTimestamp(),
      });
      tx.set(subRef, {
        uid: payment.uid,
        status: 'active',
        expiry: Timestamp.fromMillis(nextExpiryMs),
        trialUsed: true,
        updatedAt: serverTimestamp(),
        updatedBy: cleanAdminEmail,
      });

      return { nextExpiryMs };
    });
  } catch (error) {
    if (
      error instanceof Error &&
      (error.message === 'PAYMENT_NOT_FOUND' || error.message.startsWith('ALREADY_PROCESSED:'))
    ) {
      throw error;
    }
    handleFirestoreError(error, OperationType.WRITE, `payments/${payment.id}`);
  }
}

export async function adminRejectPayment(
  paymentId: string,
  reason: string,
  adminEmail = BOOTSTRAP_ADMIN_EMAIL,
): Promise<void> {
  const path = `payments/${paymentId}`;
  const note = reason.trim().slice(0, 200);
  if (!note) {
    throw new Error('REASON_REQUIRED');
  }
  const cleanAdminEmail = adminEmail.slice(0, 150);
  const payRef = doc(db, 'payments', paymentId);

  try {
    await runTransaction(db, async (tx) => {
      const paySnap = await tx.get(payRef);
      if (!paySnap.exists()) {
        throw new Error('PAYMENT_NOT_FOUND');
      }
      const curStatus = String(paySnap.data().status || '');
      if (curStatus !== 'pending') {
        throw new Error(`ALREADY_PROCESSED:${curStatus}`);
      }
      tx.update(payRef, {
        status: 'rejected',
        adminNote: note,
        rejectedAt: serverTimestamp(),
        approvedBy: cleanAdminEmail,
        updatedAt: serverTimestamp(),
      });
    });
  } catch (error) {
    if (
      error instanceof Error &&
      (error.message === 'PAYMENT_NOT_FOUND' ||
        error.message === 'REASON_REQUIRED' ||
        error.message.startsWith('ALREADY_PROCESSED:'))
    ) {
      throw error;
    }
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export interface AdminUserRow {
  profile: UserProfile;
  sub: UserSubscription | null;
}

export async function adminListUsers(): Promise<AdminUserRow[]> {
  try {
    const snap = await getDocs(query(collection(db, 'users'), limit(100)));
    const rows = await Promise.all(
      snap.docs.map(async (d) => {
        const v = d.data();
        const profile: UserProfile = {
          uid: d.id,
          name: String(v.name || ''),
          biz: String(v.biz || ''),
          ph: String(v.ph || ''),
          email: String(v.email || ''),
          profileComplete: Boolean(v.profileComplete),
          deductPersonalFromProfit: v.deductPersonalFromProfit !== false,
        };
        let sub: UserSubscription | null = null;
        try {
          const subSnap = await getDoc(doc(db, 'users', d.id, 'meta', 'sub'));
          if (subSnap.exists()) {
            const s = subSnap.data();
            sub = {
              uid: d.id,
              status: s.status as SubStatus,
              expiryMs: toMs(s.expiry),
              trialUsed: Boolean(s.trialUsed),
              updatedBy: String(s.updatedBy || ''),
            };
          }
        } catch {
          sub = null;
        }
        return { profile, sub };
      }),
    );
    return rows;
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'users');
  }
}

export async function adminSetUserSubscription(params: {
  targetUid: string;
  status: SubStatus;
  expiryMs: number;
  adminEmail: string;
}): Promise<void> {
  const path = `users/${params.targetUid}/meta/sub`;
  try {
    await setDoc(doc(db, 'users', params.targetUid, 'meta', 'sub'), {
      uid: params.targetUid,
      status: params.status,
      expiry: Timestamp.fromMillis(params.expiryMs),
      trialUsed: true,
      updatedAt: serverTimestamp(),
      updatedBy: params.adminEmail.slice(0, 150),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function deleteUserProfileDoc(uid: string): Promise<void> {
  await clearUserBookkeepingData(uid);
  const path = `users/${uid}`;
  try {
    await deleteDoc(doc(db, 'users', uid));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

// ─── Shared Bucket Classifier Catalog & Per-User Learned Rules ───────────────

function mapCatalogDoc(id: string, d: Record<string, unknown>): CatalogItemDoc {
  const rawBucket = String(d.bucket || 'ask');
  const bucket: CatalogBucket =
    rawBucket === 'product' || rawBucket === 'personal' || rawBucket === 'ask'
      ? rawBucket
      : 'ask';
  return {
    id,
    name: String(d.name || ''),
    aliases: Array.isArray(d.aliases)
      ? d.aliases.map((x) => String(x || '').trim()).filter(Boolean)
      : [],
    bucket,
    uncertain: Boolean(d.uncertain),
    confirmed: typeof d.confirmed === 'boolean' ? d.confirmed : !d.uncertain,
    ...(d.source ? { source: String(d.source) } : {}),
  };
}

export async function fetchSharedCatalog(): Promise<{
  meta: CatalogMeta;
  items: CatalogItemDoc[];
  fromFirestore: boolean;
}> {
  try {
    const [metaSnap, itemsSnap] = await Promise.all([
      getDoc(doc(db, 'config', 'catalog_meta')),
      getDocs(query(collection(db, 'catalog_items'), limit(1000))),
    ]);

    if (!itemsSnap.empty) {
      const m = metaSnap.exists() ? metaSnap.data() : {};
      const meta: CatalogMeta = {
        version: Number(m.version) || 1,
        shopExpenseKeywords: Array.isArray(m.shopExpenseKeywords)
          ? m.shopExpenseKeywords.map((x) => String(x || '').trim()).filter(Boolean)
          : DEFAULT_CATALOG_META.shopExpenseKeywords,
        personalExpenseKeywords: Array.isArray(m.personalExpenseKeywords)
          ? m.personalExpenseKeywords.map((x) => String(x || '').trim()).filter(Boolean)
          : DEFAULT_CATALOG_META.personalExpenseKeywords,
        itemCount: itemsSnap.size,
      };
      const items = itemsSnap.docs.map((docSnap) => mapCatalogDoc(docSnap.id, docSnap.data()));
      return { meta, items, fromFirestore: true };
    }
  } catch {
    // Fall back to bundled catalog JSON if offline or not yet seeded
  }

  const bundled = await fetchBundledCatalog();
  return { ...bundled, fromFirestore: false };
}

export async function adminImportCatalogBundle(
  bundle?: { meta: CatalogMeta; items: CatalogItemDoc[] },
): Promise<{ meta: CatalogMeta; items: CatalogItemDoc[]; count: number }> {
  const source = bundle || (await fetchBundledCatalog());
  if (source.items.length === 0) {
    throw new Error('CATALOG_EMPTY');
  }

  try {
    if (auth.currentUser?.emailVerified) {
      const tokenRes = await auth.currentUser.getIdTokenResult();
      if (tokenRes.claims.email_verified !== true) {
        await auth.currentUser.getIdToken(true);
      }
    }

    const metaPayload = {
      version: Math.max(1, Math.min(1000, Math.round(source.meta.version || 1))),
      shopExpenseKeywords: source.meta.shopExpenseKeywords.slice(0, 200),
      personalExpenseKeywords: source.meta.personalExpenseKeywords.slice(0, 200),
      itemCount: source.items.length,
      updatedAt: serverTimestamp(),
    };
    await setDoc(doc(db, 'config', 'catalog_meta'), metaPayload);

    for (let i = 0; i < source.items.length; i += 350) {
      const batch = writeBatch(db);
      for (const item of source.items.slice(i, i + 350)) {
        const id = sanitizeId(item.id);
        const ref = doc(db, 'catalog_items', id);
        const payload: Record<string, unknown> = {
          id,
          name: item.name.trim().slice(0, 150),
          aliases: (item.aliases || []).slice(0, 30).map((a) => String(a).trim().slice(0, 100)).filter(Boolean),
          bucket: item.bucket,
          uncertain: Boolean(item.uncertain),
          confirmed: typeof item.confirmed === 'boolean' ? item.confirmed : !item.uncertain,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        };
        if (item.source) payload.source = String(item.source).slice(0, 50);
        batch.set(ref, payload);
      }
      await batch.commit();
    }
    return { meta: source.meta, items: source.items, count: source.items.length };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, 'catalog_items');
  }
}

export async function ensureSharedCatalogSeeded(
  email: string | null | undefined,
  emailVerified: boolean,
  currentConfigAdminEmail?: string | null,
): Promise<boolean> {
  if (!isVerifiedAdmin({ email, emailVerified, adminEmailFromConfig: currentConfigAdminEmail })) {
    return false;
  }
  try {
    const existing = await getDocs(query(collection(db, 'catalog_items'), limit(5)));
    if (!existing.empty) return false;
    await adminImportCatalogBundle();
    return true;
  } catch {
    return false;
  }
}

export async function adminSaveCatalogItem(
  item: CatalogItemDoc,
  isNew: boolean,
): Promise<CatalogItemDoc> {
  const id = sanitizeId(item.id || makeId());
  const path = `catalog_items/${id}`;
  const cleanAliases = (item.aliases || [])
    .map((a) => String(a || '').trim().slice(0, 100))
    .filter(Boolean)
    .slice(0, 30);
  const normalizedItem: CatalogItemDoc = {
    id,
    name: item.name.trim().slice(0, 150) || 'আইটেম',
    aliases: cleanAliases,
    bucket: item.bucket,
    uncertain: Boolean(item.uncertain),
    confirmed: typeof item.confirmed === 'boolean' ? item.confirmed : !item.uncertain,
    ...(item.source ? { source: item.source.slice(0, 50) } : {}),
  };

  try {
    const ref = doc(db, 'catalog_items', id);
    const payload: Record<string, unknown> = {
      name: normalizedItem.name,
      aliases: normalizedItem.aliases,
      bucket: normalizedItem.bucket,
      uncertain: normalizedItem.uncertain,
      confirmed: normalizedItem.confirmed,
      updatedAt: serverTimestamp(),
    };
    if (normalizedItem.source) payload.source = normalizedItem.source;

    if (isNew) {
      await setDoc(ref, {
        ...payload,
        id,
        createdAt: serverTimestamp(),
      });
    } else {
      await updateDoc(ref, payload);
    }
    return normalizedItem;
  } catch (error) {
    handleFirestoreError(error, isNew ? OperationType.CREATE : OperationType.UPDATE, path);
  }
}

export async function adminDeleteCatalogItem(itemId: string): Promise<void> {
  const id = sanitizeId(itemId);
  const path = `catalog_items/${id}`;
  try {
    await deleteDoc(doc(db, 'catalog_items', id));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export function makeUserRuleDocId(uid: string, itemKey: string): string {
  const cleanUid = sanitizeId(uid).slice(0, 40);
  const norm = normalizeItemKey(itemKey) || itemKey.trim().toLowerCase();
  let hash = 2166136261;
  for (let i = 0; i < norm.length; i++) {
    hash ^= norm.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const hex = (hash >>> 0).toString(16).padStart(8, '0');
  return `${cleanUid}_rule_${hex}`;
}

function mapUserItemRule(id: string, d: Record<string, unknown>, fallbackUid: string): UserItemRule {
  const bRaw = String(d.bucket || 'shop_expense');
  const allowedBuckets = new Set<string>([
    'product',
    'product_purchase',
    'product_sale',
    'shop_expense',
    'personal_expense',
    'other_income',
  ]);
  const bucket = (allowedBuckets.has(bRaw) ? bRaw : 'shop_expense') as SpendBucket | MemoryBucket;
  const srcRaw = String(d.source || '');
  const source: MemoryRuleSource =
    srcRaw === 'user_corrected' || srcRaw === 'inferred' || srcRaw === 'user_confirmed'
      ? srcRaw
      : 'user_confirmed';
  return {
    id,
    uid: String(d.uid || fallbackUid),
    normalizedItem: String(d.normalizedItem || ''),
    displayName: String(d.displayName || d.normalizedItem || ''),
    bucket,
    ...(d.category ? { category: String(d.category) as ExpenseCategory } : {}),
    source,
    count: typeof d.count === 'number' && d.count >= 1 ? Math.round(d.count) : 1,
    lastUsedMs: typeof d.lastUsedMs === 'number' ? d.lastUsedMs : toMs(d.updatedAt) || Date.now(),
    conflict: Boolean(d.conflict),
    createdAtMs: toMs(d.createdAt) || Date.now(),
    updatedAtMs: toMs(d.updatedAt) || Date.now(),
  };
}

export function subscribeUserItemRules(
  uid: string,
  onRules: (rules: UserItemRule[]) => void,
  onError?: (err: Error) => void,
): Unsubscribe {
  const q = query(
    collection(db, 'user_item_rules'),
    where('uid', '==', uid),
    limit(500),
  );
  return onSnapshot(
    q,
    (snap) => {
      const items: UserItemRule[] = snap.docs
        .map((docSnap) => mapUserItemRule(docSnap.id, docSnap.data(), uid))
        .sort((a, b) => (b.updatedAtMs || 0) - (a.updatedAtMs || 0));
      onRules(items);
    },
    (err) => {
      try {
        handleFirestoreError(err, OperationType.LIST, `user_item_rules?uid=${uid}`);
      } catch (e) {
        onError?.(e as Error);
      }
    },
  );
}

export async function upsertUserItemRule(params: {
  uid: string;
  normalizedItem: string;
  displayName: string;
  bucket: SpendBucket | MemoryBucket;
  category?: ExpenseCategory;
  source?: MemoryRuleSource;
  ruleId?: string;
}): Promise<UserItemRule> {
  const cleanKey = (normalizeItemKey(params.normalizedItem) || params.normalizedItem.trim())
    .slice(0, 150);
  const cleanDisplay = (params.displayName.trim() || cleanKey).slice(0, 150);
  const id = sanitizeId(params.ruleId || makeUserRuleDocId(params.uid, cleanKey));
  const path = `user_item_rules/${id}`;
  const incomingSource: MemoryRuleSource = params.source || 'user_confirmed';

  try {
    const ref = doc(db, 'user_item_rules', id);
    const snap = await getDoc(ref);
    const existingRule = snap.exists()
      ? mapUserItemRule(snap.id, snap.data(), params.uid)
      : undefined;

    const merged = mergeUserItemRuleUpdate(existingRule, {
      uid: params.uid,
      normalizedItem: cleanKey,
      displayName: cleanDisplay,
      bucket: params.bucket,
      category: params.category,
      source: incomingSource,
    });

    const base: Record<string, unknown> = {
      normalizedItem: cleanKey,
      displayName: merged.displayName.slice(0, 150),
      bucket: merged.bucket,
      source: merged.source || incomingSource,
      count: Math.max(1, Math.round(merged.count || 1)),
      lastUsedMs: merged.lastUsedMs || Date.now(),
      conflict: Boolean(merged.conflict),
      updatedAt: serverTimestamp(),
    };
    if (merged.category) {
      base.category = String(merged.category).slice(0, 40);
    }

    if (snap.exists()) {
      await updateDoc(ref, base);
    } else {
      await setDoc(ref, {
        ...base,
        id,
        uid: params.uid,
        createdAt: serverTimestamp(),
      });
    }

    return {
      ...merged,
      id,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function deleteUserItemRule(ruleId: string): Promise<void> {
  const id = sanitizeId(ruleId);
  const path = `user_item_rules/${id}`;
  try {
    await deleteDoc(doc(db, 'user_item_rules', id));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

// ─── Per-User Private Product Aliases & Product Stats ────────────────────────

export function makeProductAliasDocId(normalizedAlias: string): string {
  const norm = normalizeAliasKey(normalizedAlias) || normalizedAlias.trim().toLowerCase();
  let hash = 2166136261;
  for (let i = 0; i < norm.length; i++) {
    hash ^= norm.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const hex = (hash >>> 0).toString(16).padStart(8, '0');
  return `al_${hex}`;
}

export function subscribeProductAliases(
  uid: string,
  onAliases: (aliases: ProductAlias[]) => void,
  onError?: (err: Error) => void,
): Unsubscribe {
  const q = query(collection(db, 'users', uid, 'product_aliases'), limit(500));
  return onSnapshot(
    q,
    (snap) => {
      const items: ProductAlias[] = snap.docs
        .map((docSnap) => {
          const d = docSnap.data();
          return {
            id: docSnap.id,
            uid: String(d.uid || uid),
            normalizedAlias: String(d.normalizedAlias || ''),
            aliasText: String(d.aliasText || d.normalizedAlias || ''),
            productId: String(d.productId || ''),
            productName: String(d.productName || ''),
            createdAtMs: toMs(d.createdAt) || Date.now(),
            updatedAtMs: toMs(d.updatedAt) || Date.now(),
          };
        })
        .sort((a, b) => (b.updatedAtMs || 0) - (a.updatedAtMs || 0));
      onAliases(items);
    },
    (err) => {
      try {
        handleFirestoreError(err, OperationType.LIST, `users/${uid}/product_aliases`);
      } catch (e) {
        onError?.(e as Error);
      }
    },
  );
}

export async function upsertProductAlias(params: {
  uid: string;
  aliasText: string;
  normalizedAlias?: string;
  productId: string;
  productName: string;
  aliasId?: string;
}): Promise<ProductAlias> {
  const norm = (normalizeAliasKey(params.normalizedAlias || params.aliasText) || params.aliasText.trim())
    .slice(0, 150);
  const cleanText = (params.aliasText.trim() || norm).slice(0, 150);
  const id = sanitizeId(params.aliasId || makeProductAliasDocId(norm));
  const path = `users/${params.uid}/product_aliases/${id}`;

  try {
    const ref = doc(db, 'users', params.uid, 'product_aliases', id);
    const snap = await getDoc(ref);
    const payload = {
      normalizedAlias: norm,
      aliasText: cleanText,
      productId: sanitizeId(params.productId),
      productName: params.productName.trim().slice(0, 150) || 'পণ্য',
      updatedAt: serverTimestamp(),
    };
    if (snap.exists()) {
      await updateDoc(ref, payload);
    } else {
      await setDoc(ref, {
        ...payload,
        id,
        uid: params.uid,
        createdAt: serverTimestamp(),
      });
    }
    return {
      id,
      uid: params.uid,
      normalizedAlias: norm,
      aliasText: cleanText,
      productId: sanitizeId(params.productId),
      productName: payload.productName,
      updatedAtMs: Date.now(),
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function deleteProductAlias(uid: string, aliasId: string): Promise<void> {
  const id = sanitizeId(aliasId);
  const path = `users/${uid}/product_aliases/${id}`;
  try {
    await deleteDoc(doc(db, 'users', uid, 'product_aliases', id));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export function subscribeProductStats(
  uid: string,
  onStats: (stats: Record<string, ProductStats>) => void,
  onError?: (err: Error) => void,
): Unsubscribe {
  const q = query(collection(db, 'users', uid, 'product_stats'), limit(500));
  return onSnapshot(
    q,
    (snap) => {
      const map: Record<string, ProductStats> = {};
      for (const docSnap of snap.docs) {
        const d = docSnap.data();
        const pid = String(d.productId || docSnap.id);
        const lp = d.lastPurchase as Record<string, unknown> | undefined;
        const ls = d.lastSale as Record<string, unknown> | undefined;
        map[pid] = {
          id: docSnap.id,
          uid: String(d.uid || uid),
          productId: pid,
          productName: String(d.productName || ''),
          ...(lp && typeof lp === 'object'
            ? {
                lastPurchase: {
                  date: String(lp.date || ''),
                  qty: Number(lp.qty) || 0,
                  unitCost: Number(lp.unitCost) || 0,
                },
              }
            : {}),
          ...(ls && typeof ls === 'object'
            ? {
                lastSale: {
                  date: String(ls.date || ''),
                  qty: Number(ls.qty) || 0,
                  unitPrice: Number(ls.unitPrice) || 0,
                },
              }
            : {}),
          ...(typeof d.typicalCost === 'number' ? { typicalCost: d.typicalCost } : {}),
          ...(typeof d.typicalPrice === 'number' ? { typicalPrice: d.typicalPrice } : {}),
          purchaseCount: typeof d.purchaseCount === 'number' ? Math.max(0, Math.round(d.purchaseCount)) : 0,
          saleCount: typeof d.saleCount === 'number' ? Math.max(0, Math.round(d.saleCount)) : 0,
          updatedAtMs: toMs(d.updatedAt) || Date.now(),
        };
      }
      onStats(map);
    },
    (err) => {
      try {
        handleFirestoreError(err, OperationType.LIST, `users/${uid}/product_stats`);
      } catch (e) {
        onError?.(e as Error);
      }
    },
  );
}

export async function recordProductStatsEvent(
  event:
    | {
        kind: 'purchase';
        uid: string;
        productId: string;
        productName: string;
        date: string;
        qty: number;
        unitCost: number;
      }
    | {
        kind: 'sale';
        uid: string;
        productId: string;
        productName: string;
        date: string;
        qty: number;
        unitPrice: number;
      },
  existing?: ProductStats,
): Promise<void> {
  const pid = sanitizeId(event.productId);
  const path = `users/${event.uid}/product_stats/${pid}`;
  try {
    const ref = doc(db, 'users', event.uid, 'product_stats', pid);
    let current = existing;
    if (!current) {
      const snap = await getDoc(ref);
      if (snap.exists()) {
        const d = snap.data();
        const lp = d.lastPurchase as Record<string, unknown> | undefined;
        const ls = d.lastSale as Record<string, unknown> | undefined;
        current = {
          id: snap.id,
          uid: event.uid,
          productId: pid,
          productName: String(d.productName || event.productName),
          ...(lp ? { lastPurchase: { date: String(lp.date), qty: Number(lp.qty) || 0, unitCost: Number(lp.unitCost) || 0 } } : {}),
          ...(ls ? { lastSale: { date: String(ls.date), qty: Number(ls.qty) || 0, unitPrice: Number(ls.unitPrice) || 0 } } : {}),
          ...(typeof d.typicalCost === 'number' ? { typicalCost: d.typicalCost } : {}),
          ...(typeof d.typicalPrice === 'number' ? { typicalPrice: d.typicalPrice } : {}),
          purchaseCount: Number(d.purchaseCount) || 0,
          saleCount: Number(d.saleCount) || 0,
        };
      }
    }

    const next = computeNextProductStats(current, {
      ...event,
      productId: pid,
    });

    const payload: Record<string, unknown> = {
      id: pid,
      uid: event.uid,
      productId: pid,
      productName: next.productName.trim().slice(0, 150) || 'পণ্য',
      purchaseCount: Math.max(0, Math.round(next.purchaseCount)),
      saleCount: Math.max(0, Math.round(next.saleCount)),
      updatedAt: serverTimestamp(),
    };
    if (next.lastPurchase) {
      payload.lastPurchase = {
        date: String(next.lastPurchase.date).slice(0, 20),
        qty: Math.max(0, Number(next.lastPurchase.qty) || 0),
        unitCost: Math.max(0, Number(next.lastPurchase.unitCost) || 0),
      };
    }
    if (next.lastSale) {
      payload.lastSale = {
        date: String(next.lastSale.date).slice(0, 20),
        qty: Math.max(0, Number(next.lastSale.qty) || 0),
        unitPrice: Math.max(0, Number(next.lastSale.unitPrice) || 0),
      };
    }
    if (typeof next.typicalCost === 'number' && next.typicalCost > 0) {
      payload.typicalCost = next.typicalCost;
    }
    if (typeof next.typicalPrice === 'number' && next.typicalPrice > 0) {
      payload.typicalPrice = next.typicalPrice;
    }

    await setDoc(ref, payload);
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function clearAllUserMemoryAndRules(uid: string): Promise<void> {
  await clearAllUserRulesOnly(uid);
  for (const sub of ['product_aliases', 'product_stats'] as const) {
    const path = `users/${uid}/${sub}`;
    try {
      const snap = await getDocs(collection(db, 'users', uid, sub));
      const docs = snap.docs;
      for (let i = 0; i < docs.length; i += 400) {
        const batch = writeBatch(db);
        docs.slice(i, i + 400).forEach((d) => batch.delete(d.ref));
        await batch.commit();
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, path);
    }
  }
}
