import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  deleteUser,
  EmailAuthProvider,
  getRedirectResult,
  onAuthStateChanged,
  reauthenticateWithCredential,
  reauthenticateWithRedirect,
  signOut,
  updatePassword,
  type User,
} from 'firebase/auth';
import { auth, googleProvider } from './firebase/config';
import {
  addTransactionDoc,
  clearAllUserMemoryAndRules,
  clearUserBookkeepingData,
  commitAtomicBatch,
  consumePendingSignupProfile,
  DEFAULT_APP_CONFIG,
  deleteDebtDoc,
  deleteNoteDoc,
  deleteProductAlias,
  deleteTransactionDoc,
  deleteUserItemRule,
  deleteUserProfileDoc,
  ensureAdminConfigSeeded,
  ensureSharedCatalogSeeded,
  ensureUserProfileAndTrial,
  fetchAppConfig,
  fetchSharedCatalog,
  importLegacyBackupToFirestore,
  recordProductStatsEvent,
  subscribeAppConfig,
  subscribePendingPaymentCount,
  subscribeProductAliases,
  subscribeProductStats,
  subscribeUserData,
  subscribeUserItemRules,
  subscribeUserNotes,
  subscribeUserPayments,
  updateTransactionDoc,
  updateUserProfile,
  upsertDebtDoc,
  upsertNoteDoc,
  upsertProductAlias,
  upsertUserItemRule,
} from './firebase/store';
import { useOnlineStatus } from './hooks/useOnlineStatus';
import type {
  AppConfig,
  AppData,
  CatalogItemDoc,
  CatalogMeta,
  ChatMessage,
  Debt,
  DebtKind,
  DebtType,
  ExpenseCategory,
  FormDraft,
  FormIntent,
  MemoryBucket,
  MemoryRuleSource,
  NoteItem,
  PageKey,
  PaymentRequest,
  PendingBucketClarification,
  PendingMemoryClarification,
  Product,
  ProductAlias,
  ProductStats,
  Purchase,
  ReportSelection,
  Sale,
  SpendBucket,
  Transaction,
  UserItemRule,
  UserProfile,
  UserSubscription,
} from './types';
import {
  analyzeLegacyMigration,
  backfillUnknownCostSales,
  buildMigrationPayload,
  computeSaleCogsSnapshot,
  computeWeightedAverageCost,
  getDebtKindForType,
  planDebtPayment,
  planDeletePurchase,
  planDeleteSale,
  recomputeWeightedCostFromHistory,
  removeDebtPaymentAndSyncSale,
  round2,
} from './utils/accounting';
import type { AdvicePayload } from './utils/analytics';
import { bn, day, getApiBaseUrl, money, tb, TY, uid } from './utils/bengali';
import {
  BUCKET_META,
  bucketFromOptionLabel,
  buildGeminiCandidateContext,
  buildResolvedSpendAction,
  extractSpendEntities,
  normalizeItemKey,
  type BucketClassifierContext,
} from './utils/bucketClassifier';
import { DEFAULT_CATALOG_META, fetchBundledCatalog } from './utils/catalogLoader';
import { guessExpenseCategory, RUNNING_EXPENSE_CATEGORIES } from './utils/categories';
import { parseAdminPaymentHash, type AdminPaymentRoute } from './utils/deepLink';
import { routeLocalCommand } from './utils/localRouter';
import {
  describeAiAction,
  findBestProductMatch,
  isQuickSaveEligible,
  loadAiActionLog,
  loadQuickSavePref,
  normalizeBengaliStt,
  parseMultiLocal,
  saveAiActionLog,
  saveQuickSavePref,
  toFormDraft,
  validateToolCalls,
  type AiAction,
  type AiActionLogEntry,
} from './utils/aiTools';
import {
  ALIAS_CLARIFY_OPTIONS,
  buildCompactGeminiMemoryContext,
  QTY_CLARIFY_OPTIONS,
  resolvePendingMemoryReply,
  type ProductMemoryContext,
} from './utils/productMemory';
import {
  answerLocal,
  buildAiContext,
  mapAiJsonToResult,
  type AiJsonResponse,
} from './utils/parser';
import {
  computeSubscriptionAccess,
  isAdminEmailMatch,
  isVerifiedAdmin,
} from './utils/subscription';
import { AdminPanel } from './components/AdminPanel';
import { AdminPaymentDeepLinkView } from './components/AdminPaymentDeepLinkView';
import { AdminVerifyScreen } from './components/AdminVerifyScreen';
import { AiHelpSheet, AiLogSheet, AiPreviewSheet } from './components/AiSheets';
import { AuthScreen } from './components/AuthScreen';
import {
  CalcSheet,
  ConfirmSheet,
  EditDebtSheet,
  FormSheet,
  PayDebtSheet,
  VoiceSheet,
  type DebtPaySubmitPayload,
} from './components/BottomSheets';
import { ErrorBoundary } from './components/ErrorBoundary';
import { AppLogo, Ico, type IconName } from './components/Icons';
import {
  ChatView,
  DebtsView,
  HomeView,
  ReportsView,
  SettingsView,
  TransactionsView,
} from './components/MainViews';
import { MigrationModal } from './components/MigrationModal';
import { NotesView, type NoteSaveInput } from './components/NotesView';
import {
  ProductsView,
  type ProductSaveInput,
  type PurchaseSaveInput,
  type SaleSaveInput,
} from './components/ProductsView';
import { ProfileCompleteScreen } from './components/ProfileCompleteScreen';
import { SubscriptionLockAndPay } from './components/SubscriptionLockAndPay';

const EMPTY_DB: AppData = {
  tx: [],
  debts: [],
  prods: [],
  purchases: [],
  sales: [],
};

const WELCOME_CHAT: ChatMessage[] = [
  {
    t: 'আসসালামু আলাইকুম! জিজ্ঞেস করুন: “আজকের হিসাব”, “এই মাসের লাভ”, “মটর কয়টা আছে কত করে কেনা”, “কার কাছে পাবো”। অথবা বলুন: “আবিরের কাছে ৫০০ টাকা পাবো”।',
  },
];

const NAV_ITEMS: Array<[PageKey, IconName, string]> = [
  ['home', 'home', 'হোম'],
  ['tx', 'tx', 'লেনদেন'],
  ['prods', 'box', 'পণ্য'],
  ['debts', 'book', 'বাকি'],
  ['report', 'chart', 'রিপোর্ট'],
  ['set', 'gear', 'সেটিংস'],
];

export default function App() {
  const isOnline = useOnlineStatus();
  const [authReady, setAuthReady] = useState(false);
  const [fbUser, setFbUser] = useState<User | null>(null);
  const [authInitError, setAuthInitError] = useState('');

  const [config, setConfig] = useState<AppConfig>(DEFAULT_APP_CONFIG);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [sub, setSub] = useState<UserSubscription | null>(null);
  const [dataLoading, setDataLoading] = useState(false);
  const [db, setDb] = useState<AppData>(EMPTY_DB);
  const [notes, setNotes] = useState<NoteItem[]>([]);
  const [payments, setPayments] = useState<PaymentRequest[]>([]);
  const [catalogMeta, setCatalogMeta] = useState<CatalogMeta>(DEFAULT_CATALOG_META);
  const [catalogItems, setCatalogItems] = useState<CatalogItemDoc[]>([]);
  const [userItemRules, setUserItemRules] = useState<UserItemRule[]>([]);
  const [productAliases, setProductAliases] = useState<ProductAlias[]>([]);
  const [productStats, setProductStats] = useState<Record<string, ProductStats>>({});
  const [pendingBucketClarification, setPendingBucketClarification] =
    useState<PendingBucketClarification | null>(null);
  const [pendingMemoryClarification, setPendingMemoryClarification] =
    useState<PendingMemoryClarification | null>(null);

  const [page, setPage] = useState<PageKey>('home');
  const [dt, setDt] = useState<DebtKind>('receive');
  const [reportSelection, setReportSelection] = useState<ReportSelection>({
    rangeKey: 'this_month',
  });
  const [chat, setChat] = useState<ChatMessage[]>(WELCOME_CHAT);
  const [toastMsg, setToastMsg] = useState('');

  // Sheets & overlays
  const [formState, setFormState] = useState<{
    draft: FormDraft;
    editingPid?: string;
    editingTx?: Transaction | null;
  } | null>(null);
  const [confirmState, setConfirmState] = useState<{
    title: string;
    message: string;
    confirmLabel: string;
    tone?: 'danger' | 'primary';
    requireWord?: string;
    requirePassword?: boolean;
    onConfirm: (extra?: { password?: string }) => Promise<void> | void;
  } | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [payingDebt, setPayingDebt] = useState<Debt | null>(null);
  const [editingDebt, setEditingDebt] = useState<Debt | null>(null);
  const [showCalc, setShowCalc] = useState(false);
  const [showMigration, setShowMigration] = useState(false);
  const [voiceTarget, setVoiceTarget] = useState<'' | 'chat' | null>(null);
  const [voiceThinking, setVoiceThinking] = useState<string | null>(null);
  const [voiceAnswer, setVoiceAnswer] = useState<{ heard: string; answer: string } | null>(null);
  const [aiPreviewState, setAiPreviewState] = useState<{
    rawText: string;
    normalizedText?: string;
    actions: AiAction[];
  } | null>(null);
  const [showAiHelp, setShowAiHelp] = useState(false);
  const [showAiLog, setShowAiLog] = useState(false);
  const [quickSaveEnabled, setQuickSaveEnabled] = useState(false);
  const [aiLog, setAiLog] = useState<AiActionLogEntry[]>([]);
  const [showPaySheet, setShowPaySheet] = useState(false);
  const [showAdmin, setShowAdmin] = useState(false);
  const [pendingPaymentCount, setPendingPaymentCount] = useState(0);
  const [deepLinkRoute, setDeepLinkRoute] = useState<AdminPaymentRoute | null>(() => {
    if (typeof window === 'undefined') return null;
    return (
      parseAdminPaymentHash(window.location.hash) ||
      parseAdminPaymentHash(sessionStorage.getItem('ah_pending_deep_link') || '')
    );
  });
  const [, setAuthCheckTick] = useState(0);

  const unsubDataRef = useRef<(() => void) | null>(null);
  const unsubNotesRef = useRef<(() => void) | null>(null);
  const unsubPayRef = useRef<(() => void) | null>(null);
  const unsubCfgRef = useRef<(() => void) | null>(null);
  const unsubRulesRef = useRef<(() => void) | null>(null);
  const unsubAliasesRef = useRef<(() => void) | null>(null);
  const unsubStatsRef = useRef<(() => void) | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const wasLockedRef = useRef(false);

  const toast = useCallback((msg: string) => {
    setToastMsg(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToastMsg(''), 2800);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    };
  }, []);

  const clearDeepLinkHash = useCallback(() => {
    setDeepLinkRoute(null);
    try {
      sessionStorage.removeItem('ah_pending_deep_link');
    } catch {
      // ignore storage errors
    }
    if (typeof window !== 'undefined' && window.location.hash.startsWith('#/admin/payments/')) {
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
    }
  }, []);

  useEffect(() => {
    const syncHash = () => {
      setDeepLinkRoute(parseAdminPaymentHash(window.location.hash));
    };
    window.addEventListener('hashchange', syncHash);
    return () => window.removeEventListener('hashchange', syncHash);
  }, []);

  // Resolve any pending Google Sign-In redirect on startup
  useEffect(() => {
    getRedirectResult(auth).catch((err) => {
      const code = (err as { code?: string })?.code;
      if (code === 'auth/unauthorized-domain') {
        setAuthInitError('এই ডোমেইনটি Firebase Authorized Domains-এ যুক্ত করা নেই');
      } else if (code && code !== 'auth/no-current-user') {
        setAuthInitError('Google লগইন সম্পন্ন করা যায়নি। আবার চেষ্টা করুন।');
      }
    });
  }, []);

  // Auth listener & Firestore subscriptions
  useEffect(() => {
    const unsubAuth = onAuthStateChanged(auth, async (user) => {
      unsubDataRef.current?.();
      unsubNotesRef.current?.();
      unsubPayRef.current?.();
      unsubCfgRef.current?.();
      unsubRulesRef.current?.();
      unsubAliasesRef.current?.();
      unsubStatsRef.current?.();
      unsubDataRef.current = null;
      unsubNotesRef.current = null;
      unsubPayRef.current = null;
      unsubCfgRef.current = null;
      unsubRulesRef.current = null;
      unsubAliasesRef.current = null;
      unsubStatsRef.current = null;

      setFbUser(user);
      if (!user) {
        setProfile(null);
        setSub(null);
        setDb(EMPTY_DB);
        setNotes([]);
        setPayments([]);
        setUserItemRules([]);
        setProductAliases([]);
        setProductStats({});
        setPendingBucketClarification(null);
        setPendingMemoryClarification(null);
        setAiLog([]);
        setQuickSaveEnabled(false);
        setAuthReady(true);
        setDataLoading(false);
        wasLockedRef.current = false;
        return;
      }
      setQuickSaveEnabled(loadQuickSavePref(user.uid));
      setAiLog(loadAiActionLog(user.uid));

      try {
        const pendingHash = sessionStorage.getItem('ah_pending_deep_link');
        if (pendingHash) {
          sessionStorage.removeItem('ah_pending_deep_link');
          const parsedPending = parseAdminPaymentHash(pendingHash);
          if (parsedPending) {
            if (!window.location.hash.startsWith('#/admin/payments/')) {
              window.history.replaceState(
                null,
                '',
                window.location.pathname + window.location.search + pendingHash,
              );
            }
            setDeepLinkRoute(parsedPending);
          }
        }
      } catch {
        // ignore sessionStorage error
      }

      setDataLoading(true);
      setAuthReady(true);
      try {
        let activeUser = user;
        const cfg = await fetchAppConfig();
        setConfig(cfg);
        unsubCfgRef.current = subscribeAppConfig(setConfig);

        if (isAdminEmailMatch(activeUser.email, cfg.adminEmail)) {
          if (!activeUser.emailVerified && navigator.onLine) {
            try {
              await activeUser.reload();
              activeUser = auth.currentUser || activeUser;
              setFbUser(activeUser);
            } catch {
              // Ignore transient reload error
            }
          }
          if (activeUser.emailVerified) {
            try {
              const tokenRes = await activeUser.getIdTokenResult();
              if (tokenRes.claims.email_verified !== true) {
                await activeUser.getIdToken(true);
              }
            } catch {
              // Ignore token refresh error offline
            }
          }
        }

        const adminCheck = isVerifiedAdmin({
          email: activeUser.email,
          emailVerified: activeUser.emailVerified,
          adminEmailFromConfig: cfg.adminEmail,
        });

        if (adminCheck) {
          try {
            await ensureAdminConfigSeeded(activeUser.email, activeUser.emailVerified, cfg.adminEmail);
            await ensureSharedCatalogSeeded(activeUser.email, activeUser.emailVerified, cfg.adminEmail);
          } catch (seedErr) {
            console.warn('Admin config seed warning:', seedErr);
          }
        }

        const isPasswordProvider = activeUser.providerData.some((p) => p.providerId === 'password');
        const pending = consumePendingSignupProfile(activeUser.email || '');
        const ensured = await ensureUserProfileAndTrial({
          uid: activeUser.uid,
          email: activeUser.email || '',
          name: pending?.name || activeUser.displayName || '',
          biz: pending?.biz,
          ph: pending?.ph,
          profileComplete: adminCheck || Boolean(pending) || isPasswordProvider,
          trialDays: cfg.trialDays,
          isAdmin: adminCheck,
        });
        setProfile(ensured.profile);
        setSub(ensured.sub);

        unsubDataRef.current = subscribeUserData(activeUser.uid, {
          onProfile: (p) => setProfile(p),
          onSub: (s) => setSub(s),
          onData: (updater) => setDb(updater),
          onError: () => toast('ডেটা লোড করতে সমস্যা হয়েছে'),
        });

        unsubNotesRef.current = subscribeUserNotes(
          activeUser.uid,
          setNotes,
          () => toast('নোট লোড করতে সমস্যা হয়েছে'),
        );

        unsubPayRef.current = subscribeUserPayments(activeUser.uid, setPayments);
        unsubRulesRef.current = subscribeUserItemRules(activeUser.uid, setUserItemRules);
        unsubAliasesRef.current = subscribeProductAliases(activeUser.uid, setProductAliases);
        unsubStatsRef.current = subscribeProductStats(activeUser.uid, setProductStats);

        void fetchSharedCatalog()
          .then((cat) => {
            setCatalogMeta(cat.meta);
            setCatalogItems(cat.items);
          })
          .catch(async () => {
            const fallback = await fetchBundledCatalog();
            setCatalogMeta(fallback.meta);
            setCatalogItems(fallback.items);
          });
      } catch (e) {
        console.error('Initialization error:', e);
        toast('ডেটা লোড করা যায়নি, ইন্টারনেট পরীক্ষা করুন');
      } finally {
        setDataLoading(false);
      }
    });

    return () => {
      unsubAuth();
      unsubDataRef.current?.();
      unsubNotesRef.current?.();
      unsubPayRef.current?.();
      unsubCfgRef.current?.();
      unsubRulesRef.current?.();
    };
  }, [toast]);

  const currentEmail = auth.currentUser?.email ?? fbUser?.email;
  const currentEmailVerified = auth.currentUser?.emailVerified ?? fbUser?.emailVerified ?? false;

  const isAdminMatch = isAdminEmailMatch(currentEmail, config.adminEmail);
  const isAdmin = isVerifiedAdmin({
    email: currentEmail,
    emailVerified: currentEmailVerified,
    adminEmailFromConfig: config.adminEmail,
  });

  useEffect(() => {
    if (!fbUser || !isAdmin) {
      setPendingPaymentCount(0);
      return;
    }
    return subscribePendingPaymentCount(setPendingPaymentCount);
  }, [fbUser, isAdmin]);

  // Record last valid online timestamp for offline grace period
  const graceStorageKey = fbUser ? `ah_valid_${fbUser.uid}` : '';
  const lastOnlineValidAtMs = graceStorageKey
    ? Number(localStorage.getItem(graceStorageKey) || '0') || null
    : null;

  const access = computeSubscriptionAccess({
    sub,
    isAdmin,
    isOnline,
    lastOnlineValidAtMs,
  });

  useEffect(() => {
    if (
      fbUser &&
      graceStorageKey &&
      isOnline &&
      (isAdmin || (sub && (sub.status === 'active' || sub.status === 'trial') && sub.expiryMs > Date.now()))
    ) {
      localStorage.setItem(graceStorageKey, String(Date.now()));
    }
  }, [fbUser, graceStorageKey, isOnline, isAdmin, sub]);

  // Toast when a locked user gets approved in real time
  useEffect(() => {
    if (!fbUser || dataLoading) return;
    if (!isAdmin && !access.allowed) {
      wasLockedRef.current = true;
    } else if (wasLockedRef.current && (isAdmin || access.allowed)) {
      wasLockedRef.current = false;
      toast('✅ আপনার সাবস্ক্রিপশন চালু হয়েছে! স্বাগতম');
    }
  }, [fbUser, dataLoading, isAdmin, access.allowed, toast]);

  const legacyNeedsMigration = useMemo(
    () => analyzeLegacyMigration(db).needsMigration,
    [db],
  );

  const openForm = (
    type: FormIntent,
    o: Partial<FormDraft> = {},
    editingPid?: string,
    editingTx?: Transaction | null,
  ) => {
    setFormState({
      editingPid,
      editingTx,
      draft: {
        type,
        amt: 0,
        note: '',
        ...(type === 'expense' ? { cat: 'অন্যান্য' as const } : {}),
        person: '',
        pid: db.prods[0]?.id || '',
        qty: 1,
        name: '',
        cost: 0,
        price: 0,
        phone: '',
        photo: '',
        date: day(),
        ...o,
      },
    });
  };

  const openEditTx = (tx: Transaction) => {
    const rawCat = tx.cat || guessExpenseCategory(tx.note, tx.k);
    const safeCat = RUNNING_EXPENSE_CATEGORIES.includes(rawCat as FormDraft['cat'] & string)
      ? (rawCat as FormDraft['cat'])
      : ('অন্যান্য' as const);

    openForm(
      tx.type,
      {
        amt: tx.amt,
        note: tx.note,
        date: tx.date || day(),
        ...(tx.type === 'expense' ? { cat: safeCat, personal: Boolean(tx.personal) } : {}),
      },
      undefined,
      tx,
    );
  };

  // ─── Phase A: Product, Purchase & Sale CRUD ─────────────────────────────────

  const handleSaveProduct = async (input: ProductSaveInput) => {
    if (!fbUser) return;
    const existing = input.id ? db.prods.find((p) => p.id === input.id) : undefined;
    const nextProd: Product = {
      id: existing?.id || uid(),
      name: input.name.trim(),
      qty: round2(Math.max(0, input.qty)),
      price: round2(Math.max(0, input.price)),
      cost: input.costUnknown ? 0 : round2(Math.max(0, input.cost)),
      costUnknown: Boolean(input.costUnknown),
      lowStockThreshold: Math.max(0, Math.round(input.lowStockThreshold)),
    };

    const ops: Parameters<typeof commitAtomicBatch>[1] = [
      { kind: 'setProduct', data: nextProd, isNew: !existing },
    ];

    if (input.backfillUnknownSales && !nextProd.costUnknown && nextProd.cost > 0) {
      const updatedSales = backfillUnknownCostSales({
        productId: nextProd.id,
        unitCost: nextProd.cost,
        sales: db.sales,
      });
      for (const s of updatedSales) {
        ops.push({ kind: 'setSale', data: s, isNew: false });
      }
    }

    await commitAtomicBatch(fbUser.uid, ops);
  };

  const handleDeleteProduct = async (prod: Product) => {
    if (!fbUser) return;
    const { deleteProductDoc } = await import('./firebase/store');
    await deleteProductDoc(fbUser.uid, prod.id);
    toast('✅ পণ্য মুছে ফেলা হয়েছে');
  };

  const handleSavePurchase = async (input: PurchaseSaveInput) => {
    if (!fbUser) return;
    const ops: Parameters<typeof commitAtomicBatch>[1] = [];

    if (input.id) {
      const oldPur = db.purchases.find((p) => p.id === input.id);
      if (!oldPur) return;
      const prod = db.prods.find((p) => p.id === oldPur.productId);
      const nextPurchase: Purchase = {
        ...oldPur,
        qty: round2(Math.max(0.01, input.qty)),
        unitCost: round2(Math.max(0, input.unitCost)),
        totalCost: round2(Math.max(0, input.totalCost)),
        date: input.date,
        ...(input.supplier ? { supplier: input.supplier } : { supplier: undefined }),
        paidNow: round2(Math.min(input.totalCost, Math.max(0, input.paidNow))),
        ...(input.sellingPrice !== undefined ? { sellingPrice: input.sellingPrice } : {}),
      };

      const oldDebt = db.debts.find(
        (d) => (oldPur.debtId && d.id === oldPur.debtId) || d.purchaseId === oldPur.id,
      );
      const due = round2(Math.max(0, nextPurchase.totalCost - nextPurchase.paidNow));

      if (due > 0) {
        const debtId = oldDebt?.id || uid();
        nextPurchase.debtId = debtId;
        const nextDebt: Debt = oldDebt
          ? {
              ...oldDebt,
              kind: 'pay',
              debtType: 'purchase_payable',
              person: input.supplier || oldDebt.person || 'সাপ্লায়ার',
              amt: due,
              paid: Math.min(oldDebt.paid, due),
              date: input.date,
              note: `${nextPurchase.productName} × ${tb(nextPurchase.qty)} ক্রয় বাকি`,
              purchaseId: nextPurchase.id,
            }
          : {
              id: debtId,
              kind: 'pay',
              debtType: 'purchase_payable',
              person: input.supplier || 'সাপ্লায়ার',
              amt: due,
              paid: 0,
              note: `${nextPurchase.productName} × ${tb(nextPurchase.qty)} ক্রয় বাকি`,
              date: input.date,
              pays: [],
              phone: '',
              photo: '',
              purchaseId: nextPurchase.id,
            };
        ops.push({ kind: 'setDebt', data: nextDebt, isNew: !oldDebt });
      } else if (oldDebt) {
        delete nextPurchase.debtId;
        ops.push({ kind: 'deleteDebt', id: oldDebt.id });
      }

      if (prod) {
        const qtyDelta = nextPurchase.qty - oldPur.qty;
        const nextQty = round2(Math.max(0, prod.qty + qtyDelta));
        const simulated = db.purchases
          .map((p) => (p.id === oldPur.id ? nextPurchase : p))
          .filter((p) => p.productId === prod.id);
        const recomputed = recomputeWeightedCostFromHistory(
          simulated,
          nextPurchase.unitCost,
          false,
        );
        const nextProd: Product = {
          ...prod,
          qty: nextQty,
          cost: recomputed.cost,
          costUnknown: recomputed.costUnknown,
          price: input.sellingPrice ?? prod.price,
        };
        ops.push({ kind: 'setProduct', data: nextProd, isNew: false });
      }

      ops.push({ kind: 'setPurchase', data: nextPurchase, isNew: false });
      await commitAtomicBatch(fbUser.uid, ops);
      return;
    }

    // Create new purchase
    const existingProd = input.productId
      ? db.prods.find((p) => p.id === input.productId)
      : db.prods.find(
          (p) => p.name.trim().toLowerCase() === (input.newProductName || '').trim().toLowerCase(),
        );

    const prodId = existingProd?.id || uid();
    const prodName = existingProd?.name || (input.newProductName || 'পণ্য').trim();
    const weighted = computeWeightedAverageCost({
      currentQty: existingProd?.qty || 0,
      currentCost: existingProd?.cost || 0,
      currentCostUnknown: existingProd?.costUnknown,
      addedQty: input.qty,
      addedUnitCost: input.unitCost,
    });

    const nextProd: Product = {
      id: prodId,
      name: prodName,
      qty: weighted.nextQty,
      cost: weighted.nextCost,
      costUnknown: weighted.costUnknown,
      price: input.sellingPrice ?? existingProd?.price ?? 0,
      ...(existingProd?.lowStockThreshold !== undefined
        ? { lowStockThreshold: existingProd.lowStockThreshold }
        : {}),
    };

    const purchaseId = uid();
    const due = round2(Math.max(0, input.totalCost - input.paidNow));
    let nextDebt: Debt | undefined;
    if (due > 0) {
      nextDebt = {
        id: uid(),
        kind: 'pay',
        debtType: 'purchase_payable',
        person: input.supplier.trim() || 'সাপ্লায়ার',
        amt: due,
        paid: 0,
        note: `${prodName} × ${tb(input.qty)} ক্রয় বাকি`,
        date: input.date,
        pays: [],
        phone: '',
        photo: '',
        purchaseId,
      };
    }

    const nextPurchase: Purchase = {
      id: purchaseId,
      productId: prodId,
      productName: prodName,
      qty: round2(input.qty),
      unitCost: round2(input.unitCost),
      totalCost: round2(input.totalCost),
      date: input.date,
      ...(input.supplier.trim() ? { supplier: input.supplier.trim() } : {}),
      paidNow: round2(Math.min(input.totalCost, Math.max(0, input.paidNow))),
      ...(nextDebt ? { debtId: nextDebt.id } : {}),
      ...(input.sellingPrice !== undefined ? { sellingPrice: input.sellingPrice } : {}),
    };

    ops.push({ kind: 'setProduct', data: nextProd, isNew: !existingProd });
    ops.push({ kind: 'setPurchase', data: nextPurchase, isNew: true });
    if (nextDebt) ops.push({ kind: 'setDebt', data: nextDebt, isNew: true });

    await commitAtomicBatch(fbUser.uid, ops);
  };

  const handleDeletePurchase = (purchase: Purchase) => {
    if (!fbUser) return;
    const plan = planDeletePurchase({
      purchase,
      products: db.prods,
      allPurchases: db.purchases,
      debts: db.debts,
    });

    setConfirmState({
      title: 'ক্রয় রেকর্ড মুছবেন?',
      message: `${
        plan.stockWouldGoNegative
          ? `সতর্কতা: এই ক্রয় (${tb(purchase.qty)} পিস) মুছলে বর্তমান স্টক কমে ০-এ নেমে যাবে। `
          : ''
      }“${purchase.productName}” (${money(purchase.totalCost)}) ক্রয় মুছে স্টক ও গড় কেনা দাম সমন্বয় করা হবে${
        plan.linkedDebt ? ` এবং যুক্ত বাকি (${plan.linkedDebt.person}) মুছে যাবে` : ''
      }।`,
      confirmLabel: 'হ্যাঁ, মুছুন',
      tone: 'danger',
      onConfirm: async () => {
        const ops: Parameters<typeof commitAtomicBatch>[1] = [
          { kind: 'deletePurchase', id: purchase.id },
        ];
        if (plan.nextProduct) {
          ops.push({ kind: 'setProduct', data: plan.nextProduct, isNew: false });
        }
        if (plan.linkedDebt) {
          ops.push({ kind: 'deleteDebt', id: plan.linkedDebt.id });
        }
        await commitAtomicBatch(fbUser.uid, ops);
        toast('✅ ক্রয় মুছে ফেলা হয়েছে');
      },
    });
  };

  const handleSaveSale = async (input: SaleSaveInput) => {
    if (!fbUser) return;
    const prod = db.prods.find((p) => p.id === input.productId);
    if (!prod) {
      toast('পণ্য খুঁজে পাওয়া যায়নি');
      return;
    }

    const ops: Parameters<typeof commitAtomicBatch>[1] = [];

    if (input.id) {
      const oldSale = db.sales.find((s) => s.id === input.id);
      if (!oldSale) return;

      const cogsPerUnit = oldSale.costUnknown ? null : oldSale.cogsPerUnit;
      const totalCogs =
        cogsPerUnit !== null && !oldSale.costUnknown ? round2(cogsPerUnit * input.qty) : null;

      const nextSale: Sale = {
        ...oldSale,
        qty: round2(input.qty),
        unitPrice: round2(input.unitPrice),
        total: round2(input.total),
        cogsPerUnit,
        totalCogs,
        costUnknown: oldSale.costUnknown,
        date: input.date,
        ...(input.customer.trim() ? { customer: input.customer.trim() } : { customer: undefined }),
        paidNow: round2(Math.min(input.total, Math.max(0, input.paidNow))),
      };

      const nextProd: Product = {
        ...prod,
        qty: round2(Math.max(0, prod.qty + oldSale.qty - input.qty)),
      };
      ops.push({ kind: 'setProduct', data: nextProd, isNew: false });

      const oldDebt = db.debts.find(
        (d) => (oldSale.debtId && d.id === oldSale.debtId) || d.saleId === oldSale.id,
      );
      const dueAtSale = round2(Math.max(0, nextSale.total - nextSale.paidNow));
      const collectedLater = round2(
        (nextSale.collections || []).reduce((s, c) => s + (Number(c.a) || 0), 0),
      );

      if (dueAtSale > 0) {
        const debtId = oldDebt?.id || uid();
        nextSale.debtId = debtId;
        const nextDebt: Debt = oldDebt
          ? {
              ...oldDebt,
              kind: 'receive',
              debtType: 'sale_receivable',
              person: input.customer.trim() || oldDebt.person || 'কাস্টমার',
              amt: dueAtSale,
              paid: Math.min(dueAtSale, collectedLater),
              date: input.date,
              note: `${nextSale.productName} × ${tb(nextSale.qty)} বিক্রি বাকি`,
              saleId: nextSale.id,
            }
          : {
              id: debtId,
              kind: 'receive',
              debtType: 'sale_receivable',
              person: input.customer.trim() || 'কাস্টমার',
              amt: dueAtSale,
              paid: Math.min(dueAtSale, collectedLater),
              note: `${nextSale.productName} × ${tb(nextSale.qty)} বিক্রি বাকি`,
              date: input.date,
              pays: [],
              phone: '',
              photo: '',
              saleId: nextSale.id,
            };
        ops.push({ kind: 'setDebt', data: nextDebt, isNew: !oldDebt });
      } else if (oldDebt) {
        delete nextSale.debtId;
        ops.push({ kind: 'deleteDebt', id: oldDebt.id });
      }

      ops.push({ kind: 'setSale', data: nextSale, isNew: false });
      await commitAtomicBatch(fbUser.uid, ops);
      return;
    }

    // Create new Sale
    const snap = computeSaleCogsSnapshot(prod, input.qty);
    const nextProd: Product = {
      ...prod,
      qty: round2(Math.max(0, prod.qty - input.qty)),
    };
    const saleId = uid();
    const dueAtSale = round2(Math.max(0, input.total - input.paidNow));
    let nextDebt: Debt | undefined;
    if (dueAtSale > 0) {
      nextDebt = {
        id: uid(),
        kind: 'receive',
        debtType: 'sale_receivable',
        person: input.customer.trim() || 'কাস্টমার',
        amt: dueAtSale,
        paid: 0,
        note: `${prod.name} × ${tb(input.qty)} বিক্রি বাকি`,
        date: input.date,
        pays: [],
        phone: '',
        photo: '',
        saleId,
      };
    }

    const nextSale: Sale = {
      id: saleId,
      productId: prod.id,
      productName: prod.name,
      qty: round2(input.qty),
      unitPrice: round2(input.unitPrice),
      total: round2(input.total),
      cogsPerUnit: snap.cogsPerUnit,
      totalCogs: snap.totalCogs,
      costUnknown: snap.costUnknown,
      date: input.date,
      ...(input.customer.trim() ? { customer: input.customer.trim() } : {}),
      paidNow: round2(Math.min(input.total, Math.max(0, input.paidNow))),
      collections: [],
      ...(nextDebt ? { debtId: nextDebt.id } : {}),
    };

    ops.push({ kind: 'setProduct', data: nextProd, isNew: false });
    ops.push({ kind: 'setSale', data: nextSale, isNew: true });
    if (nextDebt) ops.push({ kind: 'setDebt', data: nextDebt, isNew: true });

    await commitAtomicBatch(fbUser.uid, ops);
  };

  const handleDeleteSale = (sale: Sale) => {
    if (!fbUser) return;
    const plan = planDeleteSale({ sale, products: db.prods, debts: db.debts });

    setConfirmState({
      title: 'বিক্রি মুছবেন?',
      message: `“${sale.productName}” (${money(sale.total)}) মুছলে স্টকে ${tb(sale.qty)} পিস ফেরত আসবে${
        plan.recognisedProfitLost !== 0
          ? ` এবং ${money(Math.abs(plan.recognisedProfitLost))} ${
              plan.recognisedProfitLost >= 0 ? 'আয় কমে যাবে' : 'ক্ষতি মুছে যাবে'
            }`
          : ''
      }${plan.linkedDebt ? `। যুক্ত পাওনা (${plan.linkedDebt.person}) মুছে যাবে` : ''}।`,
      confirmLabel: 'হ্যাঁ, মুছুন',
      tone: 'danger',
      onConfirm: async () => {
        const ops: Parameters<typeof commitAtomicBatch>[1] = [{ kind: 'deleteSale', id: sale.id }];
        if (plan.nextProduct) {
          ops.push({ kind: 'setProduct', data: plan.nextProduct, isNew: false });
        }
        if (plan.linkedDebt) {
          ops.push({ kind: 'deleteDebt', id: plan.linkedDebt.id });
        }
        await commitAtomicBatch(fbUser.uid, ops);
        toast('✅ বিক্রি মুছে স্টক ফেরত আনা হয়েছে');
      },
    });
  };

  // ─── Draft Commit (Home/Chat/Voice/Debts FormSheet) ─────────────────────────

  const commitDraft = async (
    S: FormDraft,
    editingProductId?: string,
    editingTx?: Transaction | null,
  ) => {
    if (!fbUser) return;
    const t = S.type;
    const a = Number(S.amt) || 0;
    const d = S.date || day();

    if (editingTx && (t === 'income' || t === 'expense')) {
      if (a <= 0) {
        toast('টাকার পরিমাণ দিন');
        return;
      }
      const nextNote = S.note || (t === 'income' ? 'অন্যান্য আয়' : 'খরচ');
      const nextCat =
        t === 'expense'
          ? S.cat && RUNNING_EXPENSE_CATEGORIES.includes(S.cat)
            ? S.cat
            : guessExpenseCategory(nextNote, editingTx.k)
          : undefined;
      await updateTransactionDoc(fbUser.uid, editingTx.id, {
        amt: a,
        note: nextNote,
        date: d,
        ...(nextCat ? { cat: nextCat } : {}),
        ...(t === 'expense' ? { personal: Boolean(S.personal) } : {}),
      });
      setFormState(null);
      return;
    }

    if (t === 'income' || t === 'expense') {
      if (a <= 0) {
        toast('টাকার পরিমাণ দিন');
        return;
      }
      const nextNote = S.note || (t === 'income' ? 'অন্যান্য আয়' : 'খরচ');
      const nextCat =
        t === 'expense'
          ? S.cat && RUNNING_EXPENSE_CATEGORIES.includes(S.cat)
            ? S.cat
            : guessExpenseCategory(nextNote)
          : undefined;
      const newTx: Transaction = {
        id: uid(),
        type: t,
        amt: a,
        note: nextNote,
        ...(nextCat ? { cat: nextCat } : {}),
        ...(t === 'expense' ? { personal: Boolean(S.personal) } : {}),
        date: d,
        source: 'manual',
      };
      await addTransactionDoc(fbUser.uid, newTx);
      setFormState(null);
      return;
    }

    if (t === 'receive' || t === 'pay') {
      if (a <= 0 || !S.person.trim()) {
        toast('নাম ও টাকা দিন');
        return;
      }
      const nx = S.person.trim();
      const old = db.debts.find((x) => x.person === nx && (x.phone || x.photo));
      const resolvedType: DebtType =
        S.debtType || (t === 'pay' ? 'loan_taken' : 'loan_given');
      const newDebt: Debt = {
        id: uid(),
        kind: getDebtKindForType(resolvedType),
        debtType: resolvedType,
        person: nx,
        amt: a,
        paid: 0,
        note: S.note,
        date: d,
        pays: [],
        phone: bn(S.phone || '').replace(/\D/g, '') || old?.phone || '',
        photo: S.photo || old?.photo || '',
        ...(resolvedType === 'expense_payable' && S.cat ? { cat: S.cat } : {}),
      };
      await upsertDebtDoc(fbUser.uid, newDebt, true);
      setDt(newDebt.kind);
      setPage('debts');
      setFormState(null);
      return;
    }

    if (t === 'sale') {
      const p = db.prods.find((x) => x.id === S.pid);
      if (!p) {
        toast('পণ্য বেছে নিন');
        return;
      }
      const q = Number(S.qty) || 1;
      const total = a || round2(p.price * q);
      if (q <= 0 || total <= 0) {
        toast('টাকার পরিমাণ দিন');
        return;
      }
      const paidNow = S.paidNow !== undefined ? S.paidNow : total;
      if (paidNow < total && !S.person.trim()) {
        toast('বাকি থাকলে কাস্টমারের নাম দিন');
        return;
      }
      const runSale = async () => {
        await handleSaveSale({
          productId: p.id,
          qty: q,
          unitPrice: round2(total / q),
          total,
          date: d,
          customer: S.person.trim(),
          paidNow,
        });
        setFormState(null);
      };

      if (q > p.qty) {
        setConfirmState({
          title: 'স্টকের চেয়ে বেশি বিক্রি',
          message: `স্টকে আছে ${tb(p.qty)} পিস। তবুও ${tb(q)} পিস বিক্রি করবেন?`,
          confirmLabel: 'হ্যাঁ, বিক্রি করুন',
          tone: 'danger',
          onConfirm: runSale,
        });
        return;
      }
      await runSale();
      return;
    }

    if (t === 'buy') {
      const n = (S.name || '').trim();
      const q = Number(S.qty) || 0;
      const c = Number(S.cost) || 0;
      if (!n || q <= 0 || c <= 0) {
        toast('নাম, পিস ও দাম দিন');
        return;
      }
      const totalCost = round2(q * c);
      const paidNow = S.paidNow !== undefined ? S.paidNow : totalCost;
      if (paidNow < totalCost && !(S.supplier || '').trim()) {
        toast('বাকি থাকলে সাপ্লায়ারের নাম দিন');
        return;
      }
      const matched = db.prods.find((p) => p.name.trim().toLowerCase() === n.toLowerCase());
      await handleSavePurchase({
        productId: matched?.id,
        newProductName: matched ? undefined : n,
        qty: q,
        unitCost: c,
        totalCost,
        date: d,
        supplier: (S.supplier || '').trim(),
        sellingPrice: Number(S.price) > 0 ? Number(S.price) : undefined,
        paidNow,
      });
      setFormState(null);
      return;
    }

    // prod
    const n = (S.name || '').trim();
    if (!n) {
      toast('পণ্যের নাম দিন');
      return;
    }
    const costNum = Number(S.cost) || 0;
    await handleSaveProduct({
      id: editingProductId,
      name: n,
      qty: Number(S.qty) || 0,
      price: Number(S.price) || 0,
      cost: costNum,
      costUnknown: costNum <= 0,
      lowStockThreshold: 2,
    });
    setPage('prods');
    setFormState(null);
  };

  const handleDeleteTx = (id: string) => {
    if (!fbUser) return;
    const x = db.tx.find((t) => t.id === id);
    if (!x) return;
    setConfirmState({
      title: 'লেনদেন মুছবেন?',
      message: `“${x.note || 'লেনদেন'}” (${money(x.amt)}) মুছে ফেলা হবে।`,
      confirmLabel: 'হ্যাঁ, মুছুন',
      tone: 'danger',
      onConfirm: async () => {
        await deleteTransactionDoc(fbUser.uid, id);
        toast('✅ লেনদেন মুছে ফেলা হয়েছে');
      },
    });
  };

  // ─── Debt Payment (FIFO & Cash-basis Sync + Delete Payment) ────────────────

  const handlePayDebt = async (payload: DebtPaySubmitPayload) => {
    if (!fbUser || !payingDebt) return;
    const plan = planDebtPayment({
      debts: db.debts,
      sales: db.sales,
      direction: payingDebt.kind,
      amount: payload.amount,
      date: payload.date,
      paymentIdPrefix: uid(),
      targetDebtId: payload.targetDebtId,
      personName: payload.personName,
      typeFilter: payload.typeFilter,
    });

    if (plan.needsClarification) {
      toast(plan.needsClarification.question);
      return;
    }
    if (plan.allocations.length === 0 || plan.totalApplied <= 0) {
      toast('সঠিক টাকার পরিমাণ দিন');
      return;
    }

    const ops: Parameters<typeof commitAtomicBatch>[1] = [];

    for (const alloc of plan.allocations) {
      ops.push({ kind: 'setDebt', data: alloc.nextDebt, isNew: false });

      if (alloc.nextSale) {
        ops.push({ kind: 'setSale', data: alloc.nextSale, isNew: false });
      }
    }

    await commitAtomicBatch(fbUser.uid, ops);
    setPayingDebt(null);
  };

  const handleDeleteDebtPayment = (debt: Debt, paymentIndex: number) => {
    if (!fbUser) return;
    const targetPay = (debt.pays || [])[paymentIndex];
    if (!targetPay) return;

    const result = removeDebtPaymentAndSyncSale({
      debt,
      paymentIndex,
      sales: db.sales,
    });
    const origSale = result.nextSale
      ? db.sales.find((s) => s.id === result.nextSale!.id)
      : undefined;

    const impactNote =
      result.incomeImpact !== 0
        ? ` এবং ${money(Math.abs(result.incomeImpact))} ${
            result.incomeImpact < 0 ? 'আয় কমে যাবে' : 'ক্ষতি সমন্বয় হবে'
          }`
        : result.expenseImpact !== 0
          ? ` এবং ${money(Math.abs(result.expenseImpact))} খরচ কমে যাবে`
          : '';

    setConfirmState({
      title: 'পেমেন্ট রেকর্ড মুছবেন?',
      message: `${tb(targetPay.date)} তারিখের ${money(targetPay.a)} পেমেন্ট মুছলে ${debt.person}-এর বাকি আবার বাড়বে${impactNote}।`,
      confirmLabel: 'হ্যাঁ, মুছুন',
      tone: 'danger',
      onConfirm: async () => {
        const ops: Parameters<typeof commitAtomicBatch>[1] = [
          { kind: 'setDebt', data: result.nextDebt, isNew: false },
        ];
        if (result.nextSale && origSale) {
          ops.push({ kind: 'setSale', data: result.nextSale, isNew: false });
        }

        await commitAtomicBatch(fbUser.uid, ops);
        toast('✅ পেমেন্ট মুছে ফেলা হয়েছে');
      },
    });
  };

  const handleSaveDebt = async (
    debtId: string,
    person: string,
    phone: string,
    photo: string,
    debtType: DebtType,
    cat?: string,
  ) => {
    if (!fbUser) return;
    const d = db.debts.find((x) => x.id === debtId);
    if (!d) return;
    const oldPerson = d.person;
    const newPerson = person.trim();
    if (!newPerson) {
      toast('নাম খালি রাখা যাবে না');
      return;
    }
    const cleanPhone = bn(phone || '').replace(/\D/g, '');
    const isLinked = Boolean(d.saleId || d.purchaseId);

    const updated: Debt = {
      ...d,
      person: newPerson,
      phone: cleanPhone,
      photo,
      ...(isLinked ? {} : { debtType, kind: getDebtKindForType(debtType) }),
      ...(debtType === 'expense_payable' && cat ? { cat } : { cat: undefined }),
    };

    await upsertDebtDoc(fbUser.uid, updated, false);
    const siblings = db.debts.filter((x) => x.person === oldPerson && x.id !== d.id);
    await Promise.all(
      siblings.map((x) =>
        upsertDebtDoc(
          fbUser.uid,
          { ...x, phone: cleanPhone || x.phone, photo: photo || x.photo },
          false,
        ),
      ),
    );
    setEditingDebt(null);
  };

  const handleDeleteDebt = (id: string) => {
    if (!fbUser) return;
    const d = db.debts.find((x) => x.id === id);
    if (!d) return;
    setConfirmState({
      title: 'বাকি হিসাব মুছবেন?',
      message: `${d.person}-এর হিসাব (${money(Math.max(0, d.amt - d.paid))} বাকি) স্থায়ীভাবে মুছে ফেলা হবে।`,
      confirmLabel: 'হ্যাঁ, মুছুন',
      tone: 'danger',
      onConfirm: async () => {
        await deleteDebtDoc(fbUser.uid, id);
        toast('✅ মুছে ফেলা হয়েছে');
      },
    });
  };

  // ─── Legacy One-Time Migration ──────────────────────────────────────────────

  const handleApplyMigration = async (debtTypeOverrides: Record<string, DebtType>) => {
    if (!fbUser) return;
    const plan = analyzeLegacyMigration(db);
    if (!plan.needsMigration) {
      toast('রূপান্তর করার মতো কোনো পুরনো হিসাব নেই');
      return;
    }
    const payload = buildMigrationPayload({
      db,
      plan,
      debtTypeOverrides,
      generateId: uid,
    });

    const ops: Parameters<typeof commitAtomicBatch>[1] = [
      ...payload.newProducts.map((p) => ({ kind: 'setProduct' as const, data: p, isNew: true })),
      ...payload.newPurchases.map((p) => ({ kind: 'setPurchase' as const, data: p, isNew: true })),
      ...payload.newSales.map((s) => ({ kind: 'setSale' as const, data: s, isNew: true })),
      ...payload.updatedDebts.map((d) => ({ kind: 'setDebt' as const, data: d, isNew: false })),
      ...payload.txIdsToDelete.map((id) => ({ kind: 'deleteTx' as const, id })),
    ];

    await commitAtomicBatch(fbUser.uid, ops);
    toast('✅ পুরনো হিসাব সফলভাবে নতুন নিয়মে রূপান্তরিত হয়েছে!');
  };

  // ─── Settings Notepad CRUD (Firestore synced) ───────────────────────────────

  const handleSaveNote = async (input: NoteSaveInput) => {
    if (!fbUser) return;
    if (input.id) {
      await upsertNoteDoc(
        fbUser.uid,
        { id: input.id, title: input.title, text: input.text, pinned: input.pinned },
        false,
      );
      return;
    }

    await upsertNoteDoc(
      fbUser.uid,
      { title: input.title, text: input.text, pinned: input.pinned },
      true,
    );
  };

  const handleToggleNotePin = async (note: NoteItem) => {
    if (!fbUser) return;
    const nextPinned = !note.pinned;
    await upsertNoteDoc(
      fbUser.uid,
      { id: note.id, title: note.title, text: note.text, pinned: nextPinned },
      false,
    );
    toast(nextPinned ? '📌 নোট উপরে পিন করা হয়েছে' : 'পিন সরানো হয়েছে');
  };

  const handleDeleteNote = (note: NoteItem) => {
    if (!fbUser) return;
    setConfirmState({
      title: 'নোট মুছবেন?',
      message: `“${note.title || 'শিরোনামহীন নোট'}” স্থায়ীভাবে মুছে ফেলা হবে।`,
      confirmLabel: 'হ্যাঁ, মুছুন',
      tone: 'danger',
      onConfirm: async () => {
        await deleteNoteDoc(fbUser.uid, note.id);
        toast('✅ নোট মুছে ফেলা হয়েছে');
      },
    });
  };

  // ─── AI Routing, Multi-Action Execution & Action Log ────────────────────────

  const appendAiLog = useCallback(
    (entry: Omit<AiActionLogEntry, 'id' | 'timestampMs'>) => {
      if (!fbUser) return;
      setAiLog((prev) => {
        const next: AiActionLogEntry[] = [
          { id: uid(), timestampMs: Date.now(), ...entry },
          ...prev,
        ].slice(0, 40);
        saveAiActionLog(fbUser.uid, next);
        return next;
      });
    },
    [fbUser],
  );

  const toggleQuickSave = useCallback(() => {
    setQuickSaveEnabled((prev) => {
      const next = !prev;
      if (fbUser) saveQuickSavePref(fbUser.uid, next);
      toast(
        next
          ? '⚡ দ্রুত সেভ চালু: সিঙ্গেল হিসাব সাথে সাথে সেভ হবে'
          : 'প্রিভিউ মোড চালু: সেভ করার আগে যাচাই দেখানো হবে',
      );
      return next;
    });
  }, [fbUser, toast]);

  const executeAiActions = async (
    actionsToRun: AiAction[],
    rawText: string,
    quickSaved = false,
  ): Promise<boolean> => {
    if (!fbUser) return false;
    const ops: Parameters<typeof commitAtomicBatch>[1] = [];

    let simProds = db.prods.map((p) => ({ ...p }));
    let simDebts = db.debts.map((d) => ({ ...d, pays: [...(d.pays || [])] }));
    let simSales = db.sales.map((s) => ({ ...s, collections: [...(s.collections || [])] }));
    const summaries: string[] = [];
    const statsEvents: Array<
      | {
          kind: 'purchase';
          productId: string;
          productName: string;
          date: string;
          qty: number;
          unitCost: number;
        }
      | {
          kind: 'sale';
          productId: string;
          productName: string;
          date: string;
          qty: number;
          unitPrice: number;
        }
    > = [];
    const ruleLearns: Array<{
      normalizedItem: string;
      displayName: string;
      bucket: MemoryBucket;
      category?: ExpenseCategory;
      source: MemoryRuleSource;
    }> = [];

    for (const act of actionsToRun) {
      const desc = describeAiAction(act, {
        ...db,
        prods: simProds,
        debts: simDebts,
        sales: simSales,
      });

      if (act.type === 'add_other_income') {
        const txDate = act.date || day();
        const newTx: Transaction = {
          id: uid(),
          type: 'income',
          amt: act.amount,
          note: act.note,
          date: txDate,
          source: 'manual',
        };
        ops.push({ kind: 'setTx', data: newTx, isNew: true });
        summaries.push(desc.title);
        const itemName = act.note.trim();
        const itemKey = normalizeItemKey(itemName);
        if (itemKey && !act.skipAutoRuleLearn) {
          ruleLearns.push({
            normalizedItem: itemKey,
            displayName: itemName,
            bucket: 'other_income',
            source: act.wasCorrected ? 'user_corrected' : quickSaved ? 'inferred' : 'user_confirmed',
          });
        }
      } else if (act.type === 'add_expense') {
        const txDate = act.date || day();
        const isPersonal = Boolean(act.personal || act.bucket === 'personal_expense');
        const expCat = act.category || guessExpenseCategory(act.note);
        const newTx: Transaction = {
          id: uid(),
          type: 'expense',
          amt: act.amount,
          note: act.note,
          cat: expCat,
          personal: isPersonal,
          date: txDate,
          source: 'manual',
        };
        ops.push({ kind: 'setTx', data: newTx, isNew: true });
        summaries.push(desc.title);
        const itemName = (act.matchedItemName || act.note).trim();
        const itemKey = (act.matchedItemKey || normalizeItemKey(itemName)).trim();
        if (itemKey && !act.skipAutoRuleLearn) {
          ruleLearns.push({
            normalizedItem: itemKey,
            displayName: itemName,
            bucket: isPersonal ? 'personal_expense' : 'shop_expense',
            category: expCat,
            source: act.wasCorrected ? 'user_corrected' : quickSaved ? 'inferred' : 'user_confirmed',
          });
        }
      } else if (act.type === 'add_purchase') {
        const purDate = act.date || day();
        const existingProd = findBestProductMatch(act.productName, simProds);
        const totalCost =
          act.totalCost ?? round2((act.unitCost || 0) * act.qty);
        const unitCost =
          act.unitCost ?? (act.qty > 0 ? round2(totalCost / act.qty) : 0);
        const paidNow =
          act.paidNow !== undefined ? Math.min(totalCost, Math.max(0, act.paidNow)) : totalCost;
        const due = round2(Math.max(0, totalCost - paidNow));
        if (due > 0 && !act.supplier?.trim()) {
          toast('বাকি ক্রয়ে সাপ্লায়ারের নাম দিন');
          return false;
        }

        const prodId = existingProd?.id || uid();
        const prodName = existingProd?.name || act.productName.trim();
        const weighted = computeWeightedAverageCost({
          currentQty: existingProd?.qty || 0,
          currentCost: existingProd?.cost || 0,
          currentCostUnknown: existingProd?.costUnknown,
          addedQty: act.qty,
          addedUnitCost: unitCost,
        });
        const nextProd: Product = {
          id: prodId,
          name: prodName,
          qty: weighted.nextQty,
          cost: weighted.nextCost,
          costUnknown: weighted.costUnknown,
          price: act.sellingPrice ?? existingProd?.price ?? 0,
          ...(existingProd?.lowStockThreshold !== undefined
            ? { lowStockThreshold: existingProd.lowStockThreshold }
            : {}),
        };

        const purchaseId = uid();
        let nextDebt: Debt | undefined;
        if (due > 0) {
          nextDebt = {
            id: uid(),
            kind: 'pay',
            debtType: 'purchase_payable',
            person: act.supplier?.trim() || 'সাপ্লায়ার',
            amt: due,
            paid: 0,
            note: `${prodName} × ${tb(act.qty)} ক্রয় বাকি`,
            date: purDate,
            pays: [],
            phone: '',
            photo: '',
            purchaseId,
          };
          simDebts.push(nextDebt);
        }

        const nextPurchase: Purchase = {
          id: purchaseId,
          productId: prodId,
          productName: prodName,
          qty: round2(act.qty),
          unitCost: round2(unitCost),
          totalCost: round2(totalCost),
          date: purDate,
          ...(act.supplier?.trim() ? { supplier: act.supplier.trim() } : {}),
          paidNow: round2(paidNow),
          ...(nextDebt ? { debtId: nextDebt.id } : {}),
          ...(act.sellingPrice !== undefined ? { sellingPrice: act.sellingPrice } : {}),
        };

        ops.push({ kind: 'setProduct', data: nextProd, isNew: !existingProd });
        ops.push({ kind: 'setPurchase', data: nextPurchase, isNew: true });
        if (nextDebt) ops.push({ kind: 'setDebt', data: nextDebt, isNew: true });

        if (existingProd) {
          simProds = simProds.map((p) => (p.id === prodId ? nextProd : p));
        } else {
          simProds.push(nextProd);
        }
        statsEvents.push({
          kind: 'purchase',
          productId: prodId,
          productName: prodName,
          date: purDate,
          qty: round2(act.qty),
          unitCost: round2(unitCost),
        });
        const itemName = (act.matchedItemName || prodName).trim();
        const itemKey = (act.matchedItemKey || normalizeItemKey(itemName)).trim();
        if (itemKey && !act.skipAutoRuleLearn) {
          ruleLearns.push({
            normalizedItem: itemKey,
            displayName: itemName,
            bucket: 'product_purchase',
            source: act.wasCorrected ? 'user_corrected' : quickSaved ? 'inferred' : 'user_confirmed',
          });
        }
        summaries.push(desc.title);
      } else if (act.type === 'add_sale') {
        const saleDate = act.date || day();
        const prod = findBestProductMatch(act.productName, simProds);
        if (!prod) {
          toast(`পণ্য “${act.productName}” খুঁজে পাওয়া যায়নি`);
          return false;
        }
        const total = act.total ?? round2(prod.price * act.qty);
        if (total <= 0) {
          toast('বিক্রি মূল্য সঠিকভাবে দিন');
          return false;
        }
        const unitPrice = act.unitPrice ?? round2(total / act.qty);
        const paidNow =
          act.paidNow !== undefined ? Math.min(total, Math.max(0, act.paidNow)) : total;
        const due = round2(Math.max(0, total - paidNow));
        if (due > 0 && !act.customer?.trim()) {
          toast('বাকি বিক্রিতে কাস্টমারের নাম দিন');
          return false;
        }

        const snap = computeSaleCogsSnapshot(prod, act.qty);
        const nextProd: Product = {
          ...prod,
          qty: round2(Math.max(0, prod.qty - act.qty)),
        };
        const saleId = uid();
        let nextDebt: Debt | undefined;
        if (due > 0) {
          nextDebt = {
            id: uid(),
            kind: 'receive',
            debtType: 'sale_receivable',
            person: act.customer?.trim() || 'কাস্টমার',
            amt: due,
            paid: 0,
            note: `${prod.name} × ${tb(act.qty)} বিক্রি বাকি`,
            date: saleDate,
            pays: [],
            phone: '',
            photo: '',
            saleId,
          };
          simDebts.push(nextDebt);
        }
        const nextSale: Sale = {
          id: saleId,
          productId: prod.id,
          productName: prod.name,
          qty: round2(act.qty),
          unitPrice: round2(unitPrice),
          total: round2(total),
          cogsPerUnit: snap.cogsPerUnit,
          totalCogs: snap.totalCogs,
          costUnknown: snap.costUnknown,
          date: saleDate,
          ...(act.customer?.trim() ? { customer: act.customer.trim() } : {}),
          paidNow: round2(paidNow),
          collections: [],
          ...(nextDebt ? { debtId: nextDebt.id } : {}),
        };

        ops.push({ kind: 'setProduct', data: nextProd, isNew: false });
        ops.push({ kind: 'setSale', data: nextSale, isNew: true });
        if (nextDebt) ops.push({ kind: 'setDebt', data: nextDebt, isNew: true });

        simProds = simProds.map((p) => (p.id === prod.id ? nextProd : p));
        simSales.push(nextSale);
        statsEvents.push({
          kind: 'sale',
          productId: prod.id,
          productName: prod.name,
          date: saleDate,
          qty: round2(act.qty),
          unitPrice: round2(unitPrice),
        });
        const itemKey = normalizeItemKey(prod.name);
        if (itemKey && !act.skipAutoRuleLearn) {
          ruleLearns.push({
            normalizedItem: itemKey,
            displayName: prod.name,
            bucket: 'product_sale',
            source: act.wasCorrected ? 'user_corrected' : quickSaved ? 'inferred' : 'user_confirmed',
          });
        }
        summaries.push(desc.title);
      } else if (act.type === 'add_debt') {
        const dDate = act.date || day();
        const existingPerson = simDebts.find(
          (d) =>
            d.person.trim().toLowerCase() === act.person.trim().toLowerCase() &&
            (d.phone || d.photo),
        );
        const newDebt: Debt = {
          id: uid(),
          kind: getDebtKindForType(act.debtType),
          debtType: act.debtType,
          person: act.person.trim(),
          amt: act.amount,
          paid: 0,
          note: act.note || '',
          date: dDate,
          pays: [],
          phone: act.phone || existingPerson?.phone || '',
          photo: existingPerson?.photo || '',
          ...(act.debtType === 'expense_payable'
            ? { cat: act.category || guessExpenseCategory(act.note || '') }
            : {}),
        };
        ops.push({ kind: 'setDebt', data: newDebt, isNew: true });
        simDebts.push(newDebt);
        summaries.push(desc.title);
      } else if (act.type === 'pay_debt') {
        const payDate = act.date || day();
        const plan = planDebtPayment({
          debts: simDebts,
          sales: simSales,
          direction: act.direction,
          amount: act.amount,
          date: payDate,
          paymentIdPrefix: uid(),
          personName: act.person,
          typeFilter: act.debtTypeFilter,
        });
        if (plan.needsClarification) {
          toast(plan.needsClarification.question);
          return false;
        }
        if (plan.allocations.length === 0 || plan.totalApplied <= 0) {
          toast(`${act.person}-এর কোনো খোলা ${act.direction === 'receive' ? 'পাওনা' : 'দেনা'} নেই`);
          return false;
        }
        for (const alloc of plan.allocations) {
          ops.push({ kind: 'setDebt', data: alloc.nextDebt, isNew: false });
          simDebts = simDebts.map((d) => (d.id === alloc.debt.id ? alloc.nextDebt : d));

          if (alloc.nextSale) {
            ops.push({ kind: 'setSale', data: alloc.nextSale, isNew: false });
            simSales = simSales.map((s) => (s.id === alloc.nextSale!.id ? alloc.nextSale! : s));
          }
        }
        summaries.push(`${desc.title} (${money(plan.totalApplied)})`);
      } else if (act.type === 'upsert_product') {
        const existing = findBestProductMatch(act.productName, simProds);
        const prodId = existing?.id || uid();
        const costVal = act.costUnknown ? 0 : act.cost ?? existing?.cost ?? 0;
        const nextProd: Product = {
          id: prodId,
          name: existing?.name || act.productName.trim(),
          qty: round2(act.qty ?? existing?.qty ?? 0),
          price: round2(act.price ?? existing?.price ?? 0),
          cost: round2(costVal),
          costUnknown: act.costUnknown ?? costVal <= 0,
          lowStockThreshold: existing?.lowStockThreshold ?? 2,
        };
        ops.push({ kind: 'setProduct', data: nextProd, isNew: !existing });
        if (existing) simProds = simProds.map((p) => (p.id === prodId ? nextProd : p));
        else simProds.push(nextProd);
        summaries.push(desc.title);
      }
    }

    if (ops.length === 0) return false;

    await commitAtomicBatch(fbUser.uid, ops);

    // Update private per-user product stats & item rules after batch commits
    if (statsEvents.length > 0 || ruleLearns.length > 0) {
      await Promise.allSettled([
        ...statsEvents.map((ev) =>
          recordProductStatsEvent(
            { ...ev, uid: fbUser.uid },
            productStats[ev.productId],
          ),
        ),
        ...ruleLearns.map((r) =>
          upsertUserItemRule({
            uid: fbUser.uid,
            normalizedItem: r.normalizedItem,
            displayName: r.displayName,
            bucket: r.bucket,
            category: r.category,
            source: r.source,
          }),
        ),
      ]);
    }

    appendAiLog({
      rawText,
      summaries,
      status: 'saved',
      quickSaved,
    });
    setAiPreviewState(null);
    setFormState(null);
    return true;
  };

  const classifierCtx: BucketClassifierContext = useMemo(
    () => ({
      products: db.prods,
      catalogItems,
      userRules: userItemRules,
      shopExpenseKeywords: catalogMeta.shopExpenseKeywords,
      personalExpenseKeywords: catalogMeta.personalExpenseKeywords,
    }),
    [db.prods, catalogItems, userItemRules, catalogMeta],
  );

  const productMemoryCtx: ProductMemoryContext = useMemo(
    () => ({
      ...classifierCtx,
      aliases: productAliases,
      productStats,
    }),
    [classifierCtx, productAliases, productStats],
  );

  const handleSaveItemRule = async (params: {
    normalizedItem: string;
    displayName: string;
    bucket: SpendBucket | MemoryBucket;
    category?: ExpenseCategory;
    source?: MemoryRuleSource;
  }) => {
    if (!fbUser) return;
    await upsertUserItemRule({
      uid: fbUser.uid,
      normalizedItem: params.normalizedItem,
      displayName: params.displayName,
      bucket: params.bucket,
      category: params.category,
      source: params.source || 'user_confirmed',
    });
    toast(`✅ “${params.displayName}” নিয়ম মনে রাখা হয়েছে`);
  };

  const handleUpdateItemRule = async (rule: UserItemRule, bucket: SpendBucket | MemoryBucket) => {
    if (!fbUser) return;
    await upsertUserItemRule({
      uid: fbUser.uid,
      ruleId: rule.id,
      normalizedItem: rule.normalizedItem,
      displayName: rule.displayName,
      bucket,
      category: rule.category,
      source: 'user_corrected',
    });
    toast(`✅ “${rule.displayName}” → ${BUCKET_META[bucket].label}`);
  };

  const handleDeleteItemRule = async (ruleId: string) => {
    await deleteUserItemRule(ruleId);
    toast('✅ নিয়ম মুছে ফেলা হয়েছে');
  };

  const handleUpdateProductAlias = async (
    alias: ProductAlias,
    nextProductId: string,
    nextAliasText?: string,
  ) => {
    if (!fbUser) return;
    const prod = db.prods.find((p) => p.id === nextProductId);
    if (!prod) return;
    await upsertProductAlias({
      uid: fbUser.uid,
      aliasId: alias.id,
      aliasText: (nextAliasText || alias.aliasText).trim() || alias.aliasText,
      normalizedAlias: nextAliasText ? undefined : alias.normalizedAlias,
      productId: prod.id,
      productName: prod.name,
    });
    toast(`✅ অ্যালিয়াস আপডেট হয়েছে → ${prod.name}`);
  };

  const handleDeleteProductAlias = async (aliasId: string) => {
    if (!fbUser) return;
    await deleteProductAlias(fbUser.uid, aliasId);
    toast('✅ পণ্যের অ্যালিয়াস মুছে ফেলা হয়েছে');
  };

  const handleClearAllMemoryRules = () => {
    if (!fbUser) return;
    setConfirmState({
      title: 'সব শেখানো নিয়ম ও অ্যালিয়াস মুছবেন?',
      message: 'আপনার সব শেখানো আইটেম নিয়ম, পণ্যের অ্যালিয়াস ও পণ্যের দামের স্মৃতি মুছে যাবে। মূল হিসাব ও পণ্য ঠিক থাকবে।',
      confirmLabel: 'সব মুছুন',
      tone: 'danger',
      onConfirm: async () => {
        await clearAllUserMemoryAndRules(fbUser.uid);
        setUserItemRules([]);
        setProductAliases([]);
        setProductStats({});
        toast('✅ সব শেখানো নিয়ম ও অ্যালিয়াস মুছে ফেলা হয়েছে');
      },
    });
  };

  const handleToggleDeductPersonal = async (nextVal: boolean) => {
    if (!fbUser) return;
    await updateUserProfile(fbUser.uid, { deductPersonalFromProfit: nextVal });
    toast(
      nextVal
        ? '✅ ব্যক্তিগত খরচ নিট লাভ থেকে বাদ যাবে'
        : '✅ ব্যক্তিগত খরচ আলাদা দেখানো হবে (নিট লাভ থেকে বাদ নয়)',
    );
  };

  const callAiBackend = async (
    text: string,
  ): Promise<{ actions: AiAction[]; normalizedText?: string } | null> => {
    if (!fbUser || !isOnline) return null;
    try {
      const token = await fbUser.getIdToken();
      // NEVER send the full catalog or DB; send only compact local candidate + memory hints
      const bucketHints = buildGeminiCandidateContext(text, classifierCtx);
      const memoryHints = buildCompactGeminiMemoryContext(text, productMemoryCtx);
      const resp = await fetch(`${getApiBaseUrl()}/api/ai`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          text,
          ctx: { ...buildAiContext(db), bucketHints, memoryHints },
        }),
        signal: AbortSignal.timeout(15_000),
      });
      if (!resp.ok) return null;
      const json = (await resp.json()) as {
        actions?: AiAction[];
        normalizedText?: string;
      } & AiJsonResponse;

      if (Array.isArray(json.actions) && json.actions.length > 0) {
        return {
          actions: json.actions,
          normalizedText: json.normalizedText,
        };
      }

      // Backward-compat fallback if server returned legacy JSON shape
      const legacyMapped = mapAiJsonToResult(json, text, db);
      if (legacyMapped?.ans) {
        return { actions: [{ type: 'answer_question', answer: legacyMapped.ans }] };
      }
      if (legacyMapped?.S) {
        const s = legacyMapped.S;
        const { actions: revalidated } = validateToolCalls([
          s.type === 'income'
            ? { name: 'add_other_income', args: { amount: s.amt, note: s.note } }
            : s.type === 'expense'
              ? { name: 'add_expense', args: { amount: s.amt, note: s.note, category: s.cat } }
              : s.type === 'buy'
                ? {
                    name: 'add_purchase',
                    args: { productName: s.name, qty: s.qty, unitCost: s.cost, sellingPrice: s.price },
                  }
                : s.type === 'sale'
                  ? {
                      name: 'add_sale',
                      args: {
                        productName: db.prods.find((p) => p.id === s.pid)?.name || s.name || 'পণ্য',
                        qty: s.qty,
                        total: s.amt,
                      },
                    }
                  : s.type === 'prod'
                    ? {
                        name: 'upsert_product',
                        args: { productName: s.name, qty: s.qty, price: s.price, cost: s.cost },
                      }
                    : {
                        name: 'add_debt',
                        args: {
                          debtType: s.type === 'pay' ? 'loan_taken' : 'loan_given',
                          person: s.person,
                          amount: s.amt,
                          note: s.note,
                          phone: s.phone,
                        },
                      },
        ]);
        if (revalidated.length > 0) return { actions: revalidated };
      }
      return null;
    } catch {
      return null;
    }
  };

  const fetchAiAdvice = async (adviceCtx: AdvicePayload): Promise<string[] | null> => {
    if (!fbUser || !isOnline) return null;
    try {
      const token = await fbUser.getIdToken();
      const resp = await fetch(`${getApiBaseUrl()}/api/ai`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ mode: 'advice', adviceCtx }),
        signal: AbortSignal.timeout(15_000),
      });
      if (!resp.ok) return null;
      const json = (await resp.json()) as { tips?: unknown };
      if (Array.isArray(json.tips)) {
        const clean = json.tips.map((t) => String(t || '').trim()).filter(Boolean);
        return clean.length > 0 ? clean : null;
      }
      return null;
    } catch {
      return null;
    }
  };

  const routeCommand = async (rawText: string, from: '' | 'chat') => {
    const text = rawText.trim();
    if (!text) return;

    setVoiceTarget(null);

    // 0a. Resolve pending voice product/memory clarification (missing qty / similar product alias)
    if (pendingMemoryClarification) {
      const parenMatch = text.match(/\(([^()]+)\)\s*$/);
      const pickedReply = parenMatch ? parenMatch[1].trim() : text;
      const pending = pendingMemoryClarification;
      const memRes = resolvePendingMemoryReply({
        replyText: pickedReply,
        pending,
        ctx: productMemoryCtx,
      });

      if (memRes.kind === 'open_form') {
        setPendingMemoryClarification(null);
        const draft: FormDraft = {
          type: 'buy',
          amt: 0,
          note: '',
          person: '',
          pid: db.prods[0]?.id || '',
          qty: 1,
          name: memRes.productName,
          cost: memRes.cost,
          price: memRes.price || 0,
          ...(pending.kind === 'missing_qty' && pending.paidNow !== undefined
            ? { paidNow: pending.paidNow }
            : {}),
          cat: 'পণ্য কেনা',
          phone: '',
          photo: '',
          date: memRes.date || day(),
        };
        if (from === 'chat') {
          setChat((prev) => [
            ...prev,
            { u: 1, t: pickedReply },
            { t: `নিচের ফর্মে “${memRes.productName}”-এর পরিমাণ লিখে সেভ করুন:`, act: draft },
          ]);
        }
        setFormState({ draft });
        return;
      }

      if (memRes.kind === 'ask_followup') {
        setPendingMemoryClarification(memRes.pending);
        const q = memRes.action.question;
        const opts = memRes.action.options || [];
        if (from === 'chat') {
          setChat((prev) => [
            ...prev,
            { u: 1, t: pickedReply },
            { t: q, clarification: opts.length ? { question: q, options: opts } : undefined },
          ]);
        } else {
          setPage('chat');
          setChat((prev) => [
            ...prev,
            { u: 1, t: pickedReply },
            { t: q, clarification: opts.length ? { question: q, options: opts } : undefined },
          ]);
        }
        return;
      }

      if (memRes.kind === 'resolved') {
        setPendingMemoryClarification(null);
        if (memRes.aliasToSave && fbUser) {
          void upsertProductAlias({
            uid: fbUser.uid,
            aliasText: memRes.aliasToSave.aliasText,
            normalizedAlias: memRes.aliasToSave.normalizedAlias,
            productId: memRes.aliasToSave.productId,
            productName: memRes.aliasToSave.productName,
          }).catch(() => {});
          toast(
            `✅ “${memRes.aliasToSave.aliasText}” → “${memRes.aliasToSave.productName}” অ্যালিয়াস মনে রাখা হয়েছে`,
          );
        }

        const resolvedAct = memRes.action;
        if (quickSaveEnabled && isQuickSaveEligible([resolvedAct], db)) {
          const ok = await executeAiActions([resolvedAct], pending.rawText, true);
          if (ok) {
            const summaryTitle = describeAiAction(resolvedAct, db).title;
            setChat((prev) => [
              ...prev,
              { u: 1, t: pickedReply },
              { t: `⚡ দ্রুত সেভ হয়েছে: ${summaryTitle}` },
            ]);
            return;
          }
        }

        const desc = describeAiAction(resolvedAct, db);
        setChat((prev) => [
          ...prev,
          { u: 1, t: pickedReply },
          {
            t: `বুঝেছি:\n• ${desc.title}`,
            actions: [resolvedAct],
          },
        ]);
        setAiPreviewState({
          rawText: pending.rawText,
          actions: [resolvedAct],
        });
        return;
      }

      // kind === 'cancel': clear pending state and continue as fresh command
      setPendingMemoryClarification(null);
    }

    // 0b. Resolve pending 3-button bucket clarification reply (saves learned rule!)
    if (pendingBucketClarification) {
      const parenMatch = text.match(/\(([^()]+)\)\s*$/);
      const pickedLabel = parenMatch ? parenMatch[1].trim() : text;
      const pickedBucket = bucketFromOptionLabel(pickedLabel);

      if (pickedBucket) {
        const pending = pendingBucketClarification;
        setPendingBucketClarification(null);

        const entities = extractSpendEntities(pending.rawText);
        const resolvedAct = buildResolvedSpendAction(pickedBucket, {
          ...entities,
          itemPhrase: pending.displayItemName || entities.itemPhrase,
          normalizedItemKey: pending.normalizedItemKey || entities.normalizedItemKey,
          amt: pending.amount || entities.amt,
          totalCost: pending.totalCost ?? pending.amount ?? entities.totalCost,
          qty: pending.qty || entities.qty,
          unitCost: pending.unitCost ?? entities.unitCost,
          date: pending.date || entities.date,
        });

        // Learn per-user rule immediately so next time it auto-classifies without asking
        if (fbUser && pending.normalizedItemKey) {
          void upsertUserItemRule({
            uid: fbUser.uid,
            normalizedItem: pending.normalizedItemKey,
            displayName: pending.displayItemName,
            bucket: pickedBucket,
            category: resolvedAct.type === 'add_expense' ? resolvedAct.category : undefined,
            source: 'user_confirmed',
          }).catch(() => {});
        }

        const bucketMeta = BUCKET_META[pickedBucket];
        const hasValidAmt =
          resolvedAct.type === 'add_purchase'
            ? (resolvedAct.totalCost ?? 0) > 0
            : resolvedAct.type === 'add_expense'
              ? resolvedAct.amount > 0
              : false;

        if (!hasValidAmt) {
          const draft = toFormDraft(resolvedAct, db);
          if (from === 'chat') {
            setChat((prev) => [
              ...prev,
              { u: 1, t: pickedLabel },
              {
                t: `✅ “${pending.displayItemName}” → ${bucketMeta.label} হিসেবে মনে রাখা হয়েছে। নিচের ফর্মে টাকার পরিমাণ বসিয়ে সেভ করুন।`,
                ...(draft ? { act: draft } : {}),
              },
            ]);
          }
          if (draft) setFormState({ draft });
          return;
        }

        if (quickSaveEnabled && isQuickSaveEligible([resolvedAct], db)) {
          const ok = await executeAiActions([resolvedAct], pending.rawText, true);
          if (ok) {
            const summaryTitle = describeAiAction(resolvedAct, db).title;
            setChat((prev) => [
              ...prev,
              { u: 1, t: pickedLabel },
              { t: `⚡ ${bucketMeta.label} হিসেবে মনে রাখা ও দ্রুত সেভ হয়েছে: ${summaryTitle}` },
            ]);
            return;
          }
        }

        const desc = describeAiAction(resolvedAct, db);
        setChat((prev) => [
          ...prev,
          { u: 1, t: pickedLabel },
          {
            t: `✅ “${pending.displayItemName}” → ${bucketMeta.label} হিসেবে মনে রাখা হয়েছে:\n• ${desc.title}`,
            actions: [resolvedAct],
          },
        ]);
        setAiPreviewState({
          rawText: pending.rawText,
          actions: [resolvedAct],
        });
        return;
      }
      // User typed a new unrelated command instead of choosing a bucket button
      setPendingBucketClarification(null);
    }

    // 1. Local-first deterministic router (never calls Gemini if handled locally)
    const localResult = routeLocalCommand(text, db);
    if (localResult.handled) {
      if (localResult.navigateTo) {
        setReportSelection(localResult.navigateTo.selection);
        setPage('report');
        toast('📊 রিপোর্ট পেজে চার্ট খোলা হয়েছে');
      }

      appendAiLog({
        rawText: text,
        summaries: [(localResult.ans || '').slice(0, 120)],
        status: 'answered',
      });

      if (from === 'chat') {
        setChat((prev) => [...prev, { u: 1, t: text }, { t: localResult.ans || '' }]);
      } else {
        setVoiceAnswer({ heard: text, answer: localResult.ans || '' });
      }
      return;
    }

    // 2. Fallback to Gemini Function Calling -> multi-action local parser with Bucket & Product Memory -> local QA
    if (from === 'chat') {
      setChat((prev) => [...prev, { u: 1, t: text }, { t: '⏳ বুঝে নিচ্ছি…' }]);
    } else {
      setVoiceThinking(text);
    }

    const normalizedLocal = normalizeBengaliStt(text);
    const localParsed = parseMultiLocal(text, db, undefined, productMemoryCtx);
    const hasLocalMemClarify = Boolean(localParsed.pendingMemoryClarifications?.length);
    const aiRes = hasLocalMemClarify ? null : await callAiBackend(text);
    let actions: AiAction[] = aiRes?.actions || [];
    const normalizedText = aiRes?.normalizedText || normalizedLocal;

    if (actions.length === 0) {
      if (localParsed.actions.length > 0) {
        actions = localParsed.actions;
      } else {
        const localAns = answerLocal(normalizedLocal, db);
        actions = [{ type: 'answer_question', answer: localAns }];
      }
    }

    setVoiceThinking(null);

    // 2a. Pure answer
    if (actions.length === 1 && actions[0].type === 'answer_question') {
      const ans = actions[0].answer;
      appendAiLog({ rawText: text, summaries: [ans.slice(0, 120)], status: 'answered' });
      if (from === 'chat') {
        setChat((prev) => [...prev.slice(0, -1), { t: ans }]);
      } else {
        setVoiceAnswer({ heard: text, answer: ans });
      }
      return;
    }

    // 2b. Ambiguous -> clarification options (preserve memory or 3-bucket clarification state)
    if (actions.length === 1 && actions[0].type === 'ask_clarification') {
      const q = actions[0].question;
      const opts = actions[0].options || [];
      const localMemPending =
        actions[0].pendingMemoryClarification || localParsed.pendingMemoryClarifications?.[0];
      const isBucketClarify = opts.some((o) => bucketFromOptionLabel(o) !== null);
      const isQtyOrAliasOpts =
        opts.some((o) => QTY_CLARIFY_OPTIONS.includes(o as (typeof QTY_CLARIFY_OPTIONS)[number])) ||
        (opts.length === 2 &&
          ALIAS_CLARIFY_OPTIONS.every((a) => opts.includes(a)));

      if (localMemPending) {
        setPendingMemoryClarification(localMemPending);
      } else if (isBucketClarify) {
        const pendingMeta =
          actions[0].pendingClarification ||
          localParsed.pendingClarifications?.[0] ||
          (() => {
            const ents = extractSpendEntities(text);
            return {
              rawText: text,
              normalizedItemKey: ents.normalizedItemKey,
              displayItemName: ents.itemPhrase || text,
              amount: ents.amt,
              qty: ents.qty,
              unitCost: ents.unitCost || undefined,
              totalCost: ents.totalCost || undefined,
              isPerUnit: ents.isPerUnit,
              date: ents.date,
            };
          })();
        setPendingBucketClarification(pendingMeta);
      } else if (isQtyOrAliasOpts) {
        const ents = extractSpendEntities(text);
        if (opts.some((o) => QTY_CLARIFY_OPTIONS.includes(o as (typeof QTY_CLARIFY_OPTIONS)[number]))) {
          setPendingMemoryClarification({
            kind: 'missing_qty',
            rawText: text,
            productName: ents.itemPhrase || text,
            unitCost: ents.unitCost || ents.amt || 0,
            createNewProduct: true,
            date: ents.date,
          });
        }
      }

      if (from === 'chat') {
        setChat((prev) => [
          ...prev.slice(0, -1),
          { t: q, clarification: opts.length ? { question: q, options: opts } : undefined },
        ]);
      } else {
        setPage('chat');
        setChat((prev) => [
          ...prev,
          { u: 1, t: text },
          { t: q, clarification: opts.length ? { question: q, options: opts } : undefined },
        ]);
      }
      return;
    }

    // 2c. Quick-Save mode for unambiguous single action
    if (quickSaveEnabled && isQuickSaveEligible(actions, db)) {
      const ok = await executeAiActions(actions, text, true);
      if (ok) {
        const summaryTitle = describeAiAction(actions[0], db).title;
        if (from === 'chat') {
          setChat((prev) => [...prev.slice(0, -1), { t: `⚡ দ্রুত সেভ হয়েছে: ${summaryTitle}` }]);
        }
        return;
      }
    }

    // 2d. Show Preview & Clarification sheet / Chat summary card
    const summaryLines = actions.map((a) => `• ${describeAiAction(a, db).title}`).join('\n');
    if (from === 'chat') {
      setChat((prev) => [
        ...prev.slice(0, -1),
        {
          t: `বুঝেছি (${tb(actions.length)}টি হিসাব):\n${summaryLines}`,
          actions,
        },
      ]);
      if (
        actions.length > 1 ||
        actions.some(
          (a) =>
            Boolean(describeAiAction(a, db).clarification) ||
            Boolean(describeAiAction(a, db).bucketInfo) ||
            Boolean(describeAiAction(a, db).reasonLine) ||
            ('createNewProduct' in a && Boolean(a.createNewProduct)) ||
            ('noisyBuyRecovered' in a && Boolean(a.noisyBuyRecovered)),
        )
      ) {
        setAiPreviewState({ rawText: text, normalizedText, actions });
      }
    } else {
      setAiPreviewState({ rawText: text, normalizedText, actions });
    }
  };

  // ─── Account / Backup / Wipe ────────────────────────────────────────────────

  const clearLocalCaches = () => {
    try {
      const keysToRemove: string[] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && k.startsWith('ah_')) keysToRemove.push(k);
      }
      keysToRemove.forEach((k) => localStorage.removeItem(k));
    } catch {
      // ignore storage restrictions
    }
  };

  const performLogout = async () => {
    unsubDataRef.current?.();
    unsubNotesRef.current?.();
    unsubPayRef.current?.();
    unsubCfgRef.current?.();
    unsubRulesRef.current?.();
    unsubAliasesRef.current?.();
    unsubStatsRef.current?.();
    await signOut(auth);
    clearLocalCaches();
    clearDeepLinkHash();
    setDb(EMPTY_DB);
    setNotes([]);
    setPayments([]);
    setUserItemRules([]);
    setProductAliases([]);
    setProductStats({});
    setPendingBucketClarification(null);
    setPendingMemoryClarification(null);
    setProfile(null);
    setSub(null);
    setPage('home');
    setReportSelection({ rangeKey: 'this_month' });
    setChat(WELCOME_CHAT);
    setAiLog([]);
    setQuickSaveEnabled(false);
    setAiPreviewState(null);
    setShowAiHelp(false);
    setShowAiLog(false);
    setShowAdmin(false);
    setShowPaySheet(false);
    setShowMigration(false);
    setFormState(null);
    toast('✅ লগআউট সম্পন্ন হয়েছে');
  };

  const handleLogout = () => {
    setConfirmState({
      title: 'লগআউট করবেন?',
      message: 'আপনার সব হিসাব নিরাপদে সংরক্ষিত আছে। যেকোনো সময় আবার লগইন করতে পারবেন।',
      confirmLabel: 'লগআউট',
      tone: 'danger',
      onConfirm: performLogout,
    });
  };

  const handleSaveProfile = async (name: string, biz: string, ph: string) => {
    if (!fbUser) return;
    const cleanPhone = bn(ph).replace(/\D/g, '');
    await updateUserProfile(fbUser.uid, {
      name: name.trim() || profile?.name || 'ব্যবহারকারী',
      biz: biz.trim() || profile?.biz || 'আমার ব্যবসা',
      ph: cleanPhone,
    });
    toast('✅ সেভ হয়েছে');
  };

  const handleChangePassword = async (curPw: string, newPw: string) => {
    if (!fbUser || !fbUser.email) return;
    if (!curPw) {
      toast('বর্তমান পাসওয়ার্ড দিন');
      return;
    }
    if (newPw.length < 6) {
      toast('নতুন পাসওয়ার্ড কমপক্ষে ৬ অক্ষরের দিন');
      return;
    }
    try {
      const cred = EmailAuthProvider.credential(fbUser.email, curPw);
      await reauthenticateWithCredential(fbUser, cred);
      await updatePassword(fbUser, newPw);
      toast('✅ পাসওয়ার্ড পরিবর্তন হয়েছে');
    } catch {
      toast('বর্তমান পাসওয়ার্ড ভুল অথবা আবার লগইন করুন');
    }
  };

  const handleBackup = () => {
    const url = URL.createObjectURL(
      new Blob([JSON.stringify({ app: 'amar-hisab', db, notes })], { type: 'application/json' }),
    );
    const a = document.createElement('a');
    a.href = url;
    a.download = `amar-hisab-backup-${day()}.json`;
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 5000);
  };

  const handleRestore = (file: File) => {
    if (!fbUser) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const j = JSON.parse(String(reader.result || '{}')) as {
          db?: {
            tx?: unknown[];
            debts?: unknown[];
            prods?: unknown[];
            purchases?: unknown[];
            sales?: unknown[];
            notes?: unknown[];
          };
          notes?: unknown[];
        };
        if (!j.db || !Array.isArray(j.db.tx)) throw new Error('invalid');
        const backupData = {
          ...j.db,
          notes: Array.isArray(j.notes) ? j.notes : j.db.notes,
        };
        setConfirmState({
          title: 'ব্যাকআপ রিস্টোর করবেন?',
          message: 'বর্তমান সব লেনদেন, পণ্য, বাকি ও নোট মুছে ব্যাকআপ ফাইলের ডেটা বসবে।',
          confirmLabel: 'রিস্টোর করুন',
          tone: 'danger',
          onConfirm: async () => {
            toast('ব্যাকআপ ইমপোর্ট হচ্ছে…');
            await importLegacyBackupToFirestore(fbUser.uid, backupData);
            toast('✅ রিস্টোর হয়েছে');
          },
        });
      } catch {
        toast('ফাইলটি সঠিক নয়');
      }
    };
    reader.readAsText(file);
  };

  const handleWipeData = () => {
    if (!fbUser) return;
    setConfirmState({
      title: 'সব ডেটা মুছবেন?',
      message: 'আপনার সব লেনদেন, ক্রয়-বিক্রি, পণ্য, বাকি, নোট ও AI পরামর্শ স্থায়ীভাবে মুছে যাবে। একাউন্ট ও সাবস্ক্রিপশন ঠিক থাকবে।',
      confirmLabel: 'সব মুছুন',
      tone: 'danger',
      requireWord: 'মুছুন',
      onConfirm: async () => {
        await clearUserBookkeepingData(fbUser.uid);
        setDb(EMPTY_DB);
        setNotes([]);
        toast('✅ সব হিসাব মুছে ফেলা হয়েছে');
      },
    });
  };

  const handleDeleteAccount = () => {
    if (!fbUser) return;
    const isPass = fbUser.providerData.some((p) => p.providerId === 'password');
    setConfirmState({
      title: 'একাউন্ট স্থায়ীভাবে মুছবেন?',
      message:
        'এই কাজটি ফিরিয়ে আনা যাবে না। আপনার প্রোফাইল ও সব হিসাব মুছে যাবে এবং একাউন্ট বন্ধ হয়ে যাবে।',
      confirmLabel: 'একাউন্ট মুছুন',
      tone: 'danger',
      requirePassword: isPass,
      onConfirm: async (extra) => {
        try {
          if (isPass) {
            const pw = extra?.password || '';
            if (!pw) {
              toast('নিশ্চিত করতে পাসওয়ার্ড দিন');
              return;
            }
            const cred = EmailAuthProvider.credential(fbUser.email || '', pw);
            await reauthenticateWithCredential(fbUser, cred);
          }

          unsubDataRef.current?.();
          unsubNotesRef.current?.();
          unsubPayRef.current?.();
          unsubCfgRef.current?.();
          unsubRulesRef.current?.();
          unsubAliasesRef.current?.();
          unsubStatsRef.current?.();
          await deleteUserProfileDoc(fbUser.uid);
          await deleteUser(fbUser);
          clearLocalCaches();
          setDb(EMPTY_DB);
          setNotes([]);
          setPayments([]);
          setUserItemRules([]);
          setProductAliases([]);
          setProductStats({});
          setPendingBucketClarification(null);
          setPendingMemoryClarification(null);
          setProfile(null);
          setSub(null);
          setPage('home');
          toast('✅ একাউন্ট ও সব ডেটা মুছে ফেলা হয়েছে');
        } catch (err) {
          const code = (err as { code?: string })?.code;
          if (code === 'auth/requires-recent-login' && !isPass) {
            toast('নিরাপত্তার জন্য আবার Google লগইন করা হচ্ছে…');
            await reauthenticateWithRedirect(fbUser, googleProvider);
            return;
          }
          toast('একাউন্ট ডিলিট করা যায়নি। পাসওয়ার্ড বা সংযোগ পরীক্ষা করুন');
        }
      },
    });
  };

  // ─── Render Gates ───────────────────────────────────────────────────────────

  if (!authReady || (fbUser && dataLoading && !profile)) {
    return (
      <div className="auth">
        <div className="lg">
          <AppLogo />
        </div>
        <h2 className="c">আমার হিসাব</h2>
        <p className="c mu">লোড হচ্ছে…</p>
      </div>
    );
  }

  if (!fbUser) {
    return (
      <ErrorBoundary>
        <AuthScreen onSuccessToast={toast} initialError={authInitError} />
        {toastMsg && <div className="tst">{toastMsg}</div>}
      </ErrorBoundary>
    );
  }

  if (isAdminMatch && !currentEmailVerified) {
    return (
      <ErrorBoundary>
        <AdminVerifyScreen
          user={fbUser}
          onVerifiedRefresh={() => {
            setAuthCheckTick((n) => n + 1);
            void ensureAdminConfigSeeded(
              auth.currentUser?.email,
              Boolean(auth.currentUser?.emailVerified),
              config.adminEmail,
            ).catch(() => {});
          }}
          onToast={toast}
        />
        {toastMsg && <div className="tst">{toastMsg}</div>}
      </ErrorBoundary>
    );
  }

  if (deepLinkRoute && !isAdmin) {
    return (
      <ErrorBoundary>
        <div className="auth" style={{ maxWidth: '520px', margin: 'auto' }}>
          <div className="lg">
            <AppLogo />
          </div>
          <div className="card" data-testid="admin-access-denied-card">
            <div className="rw">
              <b className="ro" style={{ fontSize: '20px' }}>অনুমতি নেই</b>
              <span className="bg lw">শুধুমাত্র অ্যাডমিন</span>
            </div>
            <p className="mu" style={{ lineHeight: 1.55 }}>
              এই পেমেন্ট অনুমোদনের পেজটি শুধুমাত্র যাচাইকৃত অ্যাডমিন অ্যাকাউন্ট ({config.adminEmail}) থেকে দেখা ও অনুমোদন করা যাবে।
            </p>
            <div className="grid" style={{ marginTop: '6px' }}>
              <button type="button" className="btn" onClick={clearDeepLinkHash}>
                মূল পেজে ফিরে যান
              </button>
              <button type="button" className="btn r" onClick={() => void signOut(auth)}>
                লগআউট
              </button>
            </div>
          </div>
        </div>
        {toastMsg && <div className="tst">{toastMsg}</div>}
      </ErrorBoundary>
    );
  }

  if (deepLinkRoute && isAdmin) {
    return (
      <ErrorBoundary>
        <AdminPaymentDeepLinkView
          paymentId={deepLinkRoute.paymentId}
          focusReject={deepLinkRoute.focusReject}
          adminEmail={currentEmail || config.adminEmail}
          config={config}
          onExitToApp={clearDeepLinkHash}
          onOpenAdminPanel={() => {
            clearDeepLinkHash();
            setPage('set');
            setShowAdmin(true);
          }}
          onToast={toast}
        />
        {toastMsg && <div className="tst">{toastMsg}</div>}
      </ErrorBoundary>
    );
  }

  const activeProfile: UserProfile = profile || {
    uid: fbUser.uid,
    name: fbUser.displayName || 'ব্যবহারকারী',
    biz: 'আমার ব্যবসা',
    ph: '',
    email: fbUser.email || '',
    profileComplete: true,
  };

  if (!isAdmin && profile && !profile.profileComplete) {
    return (
      <ErrorBoundary>
        <ProfileCompleteScreen
          profile={profile}
          onCompleted={() =>
            toast(
              config.trialDays > 0
                ? '✅ স্বাগতম! আপনার ফ্রি ট্রায়াল চালু হয়েছে'
                : '✅ প্রোফাইল তথ্য সেভ হয়েছে',
            )
          }
          onLogout={() => void signOut(auth)}
        />
        {toastMsg && <div className="tst">{toastMsg}</div>}
      </ErrorBoundary>
    );
  }

  if (!isAdmin && !access.allowed) {
    return (
      <ErrorBoundary>
        <SubscriptionLockAndPay
          profile={activeProfile}
          sub={sub}
          config={config}
          payments={payments}
          isLockScreen
          onLogout={() => void signOut(auth)}
          onSaveProfile={handleSaveProfile}
          onToast={toast}
        />
        {toastMsg && <div className="tst">{toastMsg}</div>}
      </ErrorBoundary>
    );
  }

  return (
    <ErrorBoundary>
      {!isOnline && (
        <div
          style={{
            background: '#fff0ea',
            color: 'var(--o)',
            textAlign: 'center',
            padding: '6px 12px',
            fontSize: '12.5px',
            fontWeight: 600,
          }}
        >
          অফলাইন মোড — ইন্টারনেট এলে হিসাব সিঙ্ক হবে
        </div>
      )}

      <header className="hd">
        <div className="lg">
          <AppLogo />
        </div>
        <div className="tt">
          <b>{activeProfile.biz}</b>
          <small>আপনার ব্যবসার হিসাব</small>
        </div>
        {isAdmin && (
          <button
            type="button"
            className="ib"
            aria-label={
              pendingPaymentCount > 0
                ? `অ্যাডমিন প্যানেল (${tb(pendingPaymentCount)} অপেক্ষমাণ পেমেন্ট)`
                : 'অ্যাডমিন প্যানেল'
            }
            style={{ position: 'relative' }}
            onClick={() => setShowAdmin(true)}
          >
            <Ico name="shield" size={20} />
            {pendingPaymentCount > 0 && (
              <span
                data-testid="header-admin-pending-badge"
                style={{
                  position: 'absolute',
                  top: '-4px',
                  right: '-4px',
                  minWidth: '20px',
                  height: '20px',
                  borderRadius: '999px',
                  background: 'var(--o)',
                  color: '#fff',
                  fontSize: '11px',
                  fontWeight: 700,
                  display: 'grid',
                  placeItems: 'center',
                  padding: '0 5px',
                  border: '2px solid #fff',
                }}
              >
                {tb(pendingPaymentCount)}
              </span>
            )}
          </button>
        )}
        <button
          type="button"
          className="ib"
          aria-label="চ্যাট সহকারী"
          onClick={() => setPage('chat')}
        >
          <Ico name="chat" size={22} />
        </button>
      </header>

      <main>
        {page === 'home' && (
          <HomeView
            profile={activeProfile}
            db={db}
            pinnedNotesCount={notes.filter((n) => n.pinned).length}
            onOpenNotes={() => setPage('notes')}
            onNavigateDebts={(kind) => {
              setDt(kind);
              setPage('debts');
            }}
            onNavigateProds={() => setPage('prods')}
            onOpenForm={(t, o) => openForm(t, o)}
            onGoProdsAndToast={() => {
              setPage('prods');
              toast('আগে পণ্য যোগ করুন');
            }}
            onEditTx={openEditTx}
            onDeleteTx={handleDeleteTx}
            onOpenLegacyMigration={() => setShowMigration(true)}
          />
        )}
        {page === 'tx' && (
          <TransactionsView
            db={db}
            deductPersonalFromProfit={activeProfile.deductPersonalFromProfit !== false}
            onEditTx={openEditTx}
            onDeleteTx={handleDeleteTx}
          />
        )}
        {page === 'prods' && (
          <ProductsView
            db={db}
            onOpenVoice={() => setVoiceTarget('')}
            onToast={toast}
            onConfirmAction={(cfg) => setConfirmState(cfg)}
            onSaveProduct={handleSaveProduct}
            onDeleteProduct={handleDeleteProduct}
            onSavePurchase={handleSavePurchase}
            onDeletePurchase={handleDeletePurchase}
            onSaveSale={handleSaveSale}
            onDeleteSale={handleDeleteSale}
            legacyNeedsMigration={legacyNeedsMigration}
            onOpenLegacyMigration={() => setShowMigration(true)}
          />
        )}
        {page === 'debts' && (
          <DebtsView
            db={db}
            dt={dt}
            setDt={setDt}
            onOpenForm={(t) => openForm(t)}
            onOpenPay={(d) => setPayingDebt(d)}
            onEditDebt={(d) => setEditingDebt(d)}
            onDeleteDebt={handleDeleteDebt}
            onDeleteDebtPayment={handleDeleteDebtPayment}
          />
        )}
        {page === 'report' && (
          <ReportsView
            uid={fbUser.uid}
            isOnline={isOnline}
            profile={activeProfile}
            db={db}
            reportSelection={reportSelection}
            onChangeReportSelection={setReportSelection}
            onEditTx={openEditTx}
            onDeleteTx={handleDeleteTx}
            onFetchAiAdvice={fetchAiAdvice}
            onToast={toast}
          />
        )}
        {page === 'set' && (
          <SettingsView
            profile={activeProfile}
            sub={sub}
            isAdmin={isAdmin}
            pendingPaymentCount={pendingPaymentCount}
            isEmailProvider={fbUser.providerData.some((p) => p.providerId === 'password')}
            config={config}
            legacyNeedsMigration={legacyNeedsMigration}
            notesCount={notes.length}
            pinnedNotesCount={notes.filter((n) => n.pinned).length}
            userItemRules={userItemRules}
            productAliases={productAliases}
            prods={db.prods}
            onToggleDeductPersonal={handleToggleDeductPersonal}
            onUpdateItemRule={handleUpdateItemRule}
            onDeleteItemRule={handleDeleteItemRule}
            onUpdateProductAlias={handleUpdateProductAlias}
            onDeleteProductAlias={handleDeleteProductAlias}
            onClearAllRulesAndAliases={handleClearAllMemoryRules}
            onOpenNotes={() => setPage('notes')}
            onOpenLegacyMigration={() => setShowMigration(true)}
            onOpenCalc={() => setShowCalc(true)}
            onOpenPay={() => setShowPaySheet(true)}
            onOpenAdmin={() => setShowAdmin(true)}
            onSaveProfile={handleSaveProfile}
            onChangePassword={handleChangePassword}
            onBackup={handleBackup}
            onRestore={handleRestore}
            onLogout={handleLogout}
            onWipeData={handleWipeData}
            onDeleteAccount={handleDeleteAccount}
          />
        )}
        {page === 'notes' && (
          <NotesView
            notes={notes}
            onBack={() => setPage('set')}
            onSaveNote={handleSaveNote}
            onTogglePin={handleToggleNotePin}
            onDeleteNote={handleDeleteNote}
            onToast={toast}
          />
        )}
        {page === 'chat' && (
          <ChatView
            chat={chat}
            quickSaveEnabled={quickSaveEnabled}
            logCount={aiLog.length}
            onToggleQuickSave={toggleQuickSave}
            onOpenHelp={() => setShowAiHelp(true)}
            onOpenLog={() => setShowAiLog(true)}
            onSend={(text) => void routeCommand(text, 'chat')}
            onOpenVoice={() => setVoiceTarget('chat')}
            onOpenActionDraft={(d) => setFormState({ draft: d })}
            onOpenPreviewActions={(actions, userText) =>
              setAiPreviewState({ rawText: userText, actions })
            }
          />
        )}
      </main>

      {page !== 'chat' && (
        <button
          type="button"
          className="fab"
          aria-label="ভয়েস সহকারী"
          onClick={() => setVoiceTarget('')}
        >
          <Ico name="mic" size={28} />
        </button>
      )}

      <nav aria-label="মূল মেনু">
        {NAV_ITEMS.map(([k, i, l]) => (
          <button
            key={k}
            type="button"
            className={page === k || (k === 'set' && page === 'notes') ? 'on' : ''}
            onClick={() => {
              setPage(k);
              window.scrollTo(0, 0);
            }}
          >
            <i>
              <Ico name={i} size={22} />
            </i>
            {l}
          </button>
        ))}
      </nav>

      {voiceTarget !== null && (
        <VoiceSheet
          onClose={() => setVoiceTarget(null)}
          onSubmitText={(text) => void routeCommand(text, voiceTarget)}
          onOpenHelp={() => {
            setVoiceTarget(null);
            setShowAiHelp(true);
          }}
          quickSaveEnabled={quickSaveEnabled}
          onToggleQuickSave={toggleQuickSave}
        />
      )}

      {aiPreviewState && (
        <AiPreviewSheet
          rawText={aiPreviewState.rawText}
          normalizedText={aiPreviewState.normalizedText}
          initialActions={aiPreviewState.actions}
          db={db}
          onClose={() => {
            appendAiLog({
              rawText: aiPreviewState.rawText,
              summaries: aiPreviewState.actions.map((a) => describeAiAction(a, db).title),
              status: 'cancelled',
            });
            setAiPreviewState(null);
          }}
          onConfirmActions={async (selectedActions, rawText) => {
            await executeAiActions(selectedActions, rawText, false);
          }}
          onEditSingleDraft={(draft) => {
            setAiPreviewState(null);
            setFormState({ draft });
          }}
          onSaveItemRule={handleSaveItemRule}
        />
      )}

      {showAiHelp && (
        <AiHelpSheet
          onClose={() => setShowAiHelp(false)}
          onSelectExample={(cmd) => {
            setPage('chat');
            void routeCommand(cmd, 'chat');
          }}
        />
      )}

      {showAiLog && (
        <AiLogSheet
          entries={aiLog}
          onClose={() => setShowAiLog(false)}
          onClear={() => {
            setAiLog([]);
            saveAiActionLog(fbUser.uid, []);
            toast('✅ অ্যাকশন লগ মুছে ফেলা হয়েছে');
          }}
          onReplay={(cmd) => {
            setPage('chat');
            void routeCommand(cmd, 'chat');
          }}
        />
      )}

      {voiceThinking && (
        <div className="ov open" role="status" aria-live="polite">
          <div className="bk" />
          <div className="sh">
            <div className="sh-h">
              <b>বুঝে নিচ্ছি…</b>
            </div>
            <div className="heard">🎙️ {voiceThinking}</div>
            <div className="tr">⏳</div>
          </div>
        </div>
      )}

      {voiceAnswer && (
        <div className="ov open" role="dialog" aria-modal="true" aria-label="উত্তর">
          <div className="bk" onClick={() => setVoiceAnswer(null)} />
          <div className="sh">
            <div className="sh-h">
              <b>উত্তর</b>
              <button type="button" aria-label="বন্ধ করুন" onClick={() => setVoiceAnswer(null)}>
                ✕
              </button>
            </div>
            <div className="heard">🎙️ {voiceAnswer.heard}</div>
            <div className="bub" style={{ maxWidth: '100%' }}>
              {voiceAnswer.answer}
            </div>
            <button type="button" className="btn" onClick={() => setVoiceAnswer(null)}>
              ঠিক আছে
            </button>
          </div>
        </div>
      )}

      {formState && (
        <FormSheet
          initialDraft={formState.draft}
          editingProductId={formState.editingPid}
          editingTx={formState.editingTx}
          prods={db.prods}
          onClose={() => setFormState(null)}
          onCommit={(draft, pid, edTx) => void commitDraft(draft, pid, edTx)}
        />
      )}

      {payingDebt && (
        <PayDebtSheet
          debt={payingDebt}
          db={db}
          onClose={() => setPayingDebt(null)}
          onPay={(payload) => handlePayDebt(payload)}
        />
      )}

      {editingDebt && (
        <EditDebtSheet
          debt={editingDebt}
          onClose={() => setEditingDebt(null)}
          onSave={(id, person, phone, photo, debtType, cat) =>
            void handleSaveDebt(id, person, phone, photo, debtType, cat)
          }
        />
      )}

      {showMigration && (
        <MigrationModal
          db={db}
          onClose={() => setShowMigration(false)}
          onApplyMigration={handleApplyMigration}
        />
      )}

      {showCalc && (
        <CalcSheet
          onClose={() => setShowCalc(false)}
          onUseAmount={(t, amt) => {
            setShowCalc(false);
            openForm(t, { amt });
          }}
          onToast={toast}
        />
      )}

      {showPaySheet && (
        <SubscriptionLockAndPay
          profile={activeProfile}
          sub={sub}
          config={config}
          payments={payments}
          onClose={() => setShowPaySheet(false)}
          onToast={toast}
        />
      )}

      {showAdmin && isAdmin && (
        <AdminPanel
          adminEmail={fbUser.email || config.adminEmail}
          config={config}
          onClose={() => setShowAdmin(false)}
          onToast={toast}
          onConfigSaved={(cfg) => setConfig(cfg)}
          onCatalogUpdated={(items) => setCatalogItems(items)}
        />
      )}

      {confirmState && (
        <ConfirmSheet
          title={confirmState.title}
          message={confirmState.message}
          confirmLabel={confirmState.confirmLabel}
          tone={confirmState.tone}
          requireWord={confirmState.requireWord}
          requirePassword={confirmState.requirePassword}
          busy={confirmBusy}
          zIndex={30}
          onCancel={() => {
            if (!confirmBusy) setConfirmState(null);
          }}
          onConfirm={(extra) => {
            setConfirmBusy(true);
            Promise.resolve(confirmState.onConfirm(extra))
              .catch(() => {
                toast('কাজটি সম্পন্ন করা যায়নি, আবার চেষ্টা করুন');
              })
              .finally(() => {
                setConfirmBusy(false);
                setConfirmState(null);
              });
          }}
        />
      )}

      {toastMsg && <div className="tst">{toastMsg}</div>}
    </ErrorBoundary>
  );
}
