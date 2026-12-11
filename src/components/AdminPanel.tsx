import React, { useEffect, useState } from 'react';
import type {
  AppConfig,
  CatalogBucket,
  CatalogItemDoc,
  PaymentRequest,
  SubStatus,
} from '../types';
import {
  adminApprovePayment,
  adminDeleteCatalogItem,
  adminImportCatalogBundle,
  adminListUsers,
  adminRejectPayment,
  adminSaveCatalogItem,
  adminSetUserSubscription,
  fetchSharedCatalog,
  saveAppConfig,
  subscribeAllPayments,
  type AdminUserRow,
} from '../firebase/store';
import { notifyCustomerPaymentDecision, resendAdminPaymentEmail } from '../firebase/paymentApi';
import { formatBnDate, money, tb, uid as makeId } from '../utils/bengali';
import {
  filterPaymentHistory,
  formatDhakaDateTime,
  type HistoryStatusFilter,
} from '../utils/paymentEmail';
import { computeRenewedExpiryMs } from '../utils/subscription';
import { ConfirmSheet } from './BottomSheets';
import { VoiceInput } from './VoiceField';

interface Props {
  adminEmail: string;
  config: AppConfig;
  onClose: () => void;
  onToast: (msg: string) => void;
  onConfigSaved: (cfg: AppConfig) => void;
  onCatalogUpdated?: (items: CatalogItemDoc[]) => void;
}

export const AdminPanel: React.FC<Props> = ({
  adminEmail,
  config,
  onClose,
  onToast,
  onConfigSaved,
  onCatalogUpdated,
}) => {
  const [tab, setTab] = useState<'payments' | 'history' | 'users' | 'catalog' | 'config'>(
    'payments',
  );
  const [payments, setPayments] = useState<PaymentRequest[]>([]);
  const [users, setUsers] = useState<AdminUserRow[]>([]);
  const [catalogItems, setCatalogItems] = useState<CatalogItemDoc[]>([]);
  const [catalogFromDb, setCatalogFromDb] = useState(false);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [catalogFilter, setCatalogFilter] = useState<'uncertain' | 'all' | CatalogBucket>(
    'uncertain',
  );
  const [catalogSearch, setCatalogSearch] = useState('');
  const [newCatName, setNewCatName] = useState('');
  const [newCatAliases, setNewCatAliases] = useState('');
  const [newCatBucket, setNewCatBucket] = useState<CatalogBucket>('product');

  const [search, setSearch] = useState('');
  const [historyFilter, setHistoryFilter] = useState<HistoryStatusFilter>('all');
  const [historySearch, setHistorySearch] = useState('');
  const [loadingUsers, setLoadingUsers] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [resendingId, setResendingId] = useState<string | null>(null);
  const [rejectingId, setRejectingId] = useState<string | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [confirmState, setConfirmState] = useState<{
    title: string;
    message: string;
    confirmLabel: string;
    tone: 'primary' | 'danger';
    run: () => Promise<void>;
  } | null>(null);

  const [cfgForm, setCfgForm] = useState<AppConfig>(config);

  useEffect(() => {
    setCfgForm(config);
  }, [config]);

  useEffect(() => {
    const unsub = subscribeAllPayments(
      (items) => setPayments(items),
      () => onToast('পেমেন্ট তালিকা লোড করা যায়নি'),
    );
    return unsub;
  }, [onToast]);

  const loadUsers = async () => {
    setLoadingUsers(true);
    try {
      const list = await adminListUsers();
      setUsers(list);
    } catch {
      onToast('ব্যবহারকারী তালিকা লোড করা যায়নি');
    } finally {
      setLoadingUsers(false);
    }
  };

  const loadCatalog = async () => {
    setCatalogLoading(true);
    try {
      const res = await fetchSharedCatalog();
      setCatalogItems(res.items);
      setCatalogFromDb(res.fromFirestore);
    } catch {
      onToast('ক্যাটালগ লোড করা যায়নি');
    } finally {
      setCatalogLoading(false);
    }
  };

  useEffect(() => {
    if (tab === 'users' && users.length === 0) {
      void loadUsers();
    }
    if (tab === 'catalog' && catalogItems.length === 0) {
      void loadCatalog();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab]);

  const requestApprove = (p: PaymentRequest) => {
    setConfirmState({
      title: 'পেমেন্ট অনুমোদন করবেন?',
      message: `${p.userName} (${p.shopName})-এর ${money(p.amount)} পেমেন্ট (TrxID: ${p.trxId}) অনুমোদন করে +৩০ দিন চালু করা হবে।`,
      confirmLabel: 'হ্যাঁ, অনুমোদন করুন',
      tone: 'primary',
      run: async () => {
        setBusyId(p.id);
        try {
          await adminApprovePayment(p, adminEmail);
          onToast('✅ পেমেন্ট অনুমোদিত হয়েছে (+৩০ দিন)');
          if (config.notifyCustomerEmail !== false) {
            void notifyCustomerPaymentDecision(p.id);
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : '';
          onToast(
            msg.startsWith('ALREADY_PROCESSED:')
              ? 'আগেই এপ্রুভ/রিজেক্ট করা হয়েছে'
              : 'অনুমোদন করা যায়নি',
          );
        } finally {
          setBusyId(null);
        }
      },
    });
  };

  const requestReject = (p: PaymentRequest) => {
    const cleanReason = rejectReason.trim();
    if (!cleanReason) {
      onToast('বাতিলের কারণ লেখা বাধ্যতামূলক');
      return;
    }
    setConfirmState({
      title: 'পেমেন্ট বাতিল করবেন?',
      message: `${p.userName}-এর পেমেন্ট (TrxID: ${p.trxId}) “${cleanReason}” কারণে বাতিল করা হবে।`,
      confirmLabel: 'হ্যাঁ, বাতিল করুন',
      tone: 'danger',
      run: async () => {
        setBusyId(p.id);
        try {
          await adminRejectPayment(p.id, cleanReason, adminEmail);
          setRejectingId(null);
          setRejectReason('');
          onToast('পেমেন্ট বাতিল করা হয়েছে');
          if (config.notifyCustomerEmail !== false) {
            void notifyCustomerPaymentDecision(p.id);
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : '';
          onToast(
            msg.startsWith('ALREADY_PROCESSED:')
              ? 'আগেই এপ্রুভ/রিজেক্ট করা হয়েছে'
              : 'বাতিল করা যায়নি',
          );
        } finally {
          setBusyId(null);
        }
      },
    });
  };

  const handleResendEmail = async (paymentId: string) => {
    setResendingId(paymentId);
    try {
      const res = await resendAdminPaymentEmail(paymentId);
      onToast(
        res.emailStatus === 'sent'
          ? '✅ ইমেইল আবার পাঠানো হয়েছে'
          : '⚠️ ইমেইল পাঠানো যায়নি (SMTP কনফিগারেশন দেখুন)',
      );
    } finally {
      setResendingId(null);
    }
  };

  const handleExtendUser = async (row: AdminUserRow) => {
    setBusyId(row.profile.uid);
    try {
      const nextMs = computeRenewedExpiryMs(row.sub?.expiryMs || 0, Date.now());
      await adminSetUserSubscription({
        targetUid: row.profile.uid,
        status: 'active',
        expiryMs: nextMs,
        adminEmail,
      });
      onToast(`✅ ${row.profile.name}-এর মেয়াদ +৩০ দিন বাড়ানো হয়েছে`);
      await loadUsers();
    } catch {
      onToast('আপডেট করা যায়নি');
    } finally {
      setBusyId(null);
    }
  };

  const requestSetStatus = (row: AdminUserRow, status: SubStatus) => {
    setConfirmState({
      title: 'সাবস্ক্রিপশন বন্ধ করবেন?',
      message: `${row.profile.name} (${row.profile.biz})-এর সাবস্ক্রিপশন বন্ধ করা হবে।`,
      confirmLabel: 'হ্যাঁ, বন্ধ করুন',
      tone: 'danger',
      run: async () => {
        setBusyId(row.profile.uid);
        try {
          const expiryMs =
            status === 'cancelled' || status === 'expired'
              ? Date.now() - 1000
              : Math.max(Date.now() + 30 * 86400_000, row.sub?.expiryMs || 0);
          await adminSetUserSubscription({
            targetUid: row.profile.uid,
            status,
            expiryMs,
            adminEmail,
          });
          onToast('✅ স্ট্যাটাস আপডেট হয়েছে');
          await loadUsers();
        } catch {
          onToast('আপডেট করা যায়নি');
        } finally {
          setBusyId(null);
        }
      },
    });
  };

  const handleSaveConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusyId('config');
    try {
      await saveAppConfig(cfgForm);
      onConfigSaved(cfgForm);
      onToast('✅ কনফিগ সেভ হয়েছে');
    } catch {
      onToast('কনফিগ সেভ করা যায়নি');
    } finally {
      setBusyId(null);
    }
  };

  const q = search.trim().toLowerCase();
  const filteredUsers = users.filter(
    (r) =>
      !q ||
      r.profile.name.toLowerCase().includes(q) ||
      r.profile.biz.toLowerCase().includes(q) ||
      r.profile.email.toLowerCase().includes(q) ||
      r.profile.ph.includes(q),
  );

  const handleImportCatalogToFirestore = async () => {
    setBusyId('catalog_import');
    try {
      const res = await adminImportCatalogBundle();
      setCatalogItems(res.items);
      setCatalogFromDb(true);
      onCatalogUpdated?.(res.items);
      onToast(`✅ ${tb(res.count)}টি আইটেম ফায়ারস্টোরে সেভ হয়েছে`);
    } catch {
      onToast('ক্যাটালগ ইমপোর্ট করা যায়নি');
    } finally {
      setBusyId(null);
    }
  };

  const handleConfirmCatalogItem = async (
    item: CatalogItemDoc,
    nextBucket?: CatalogBucket,
  ) => {
    setBusyId(item.id);
    try {
      const updated: CatalogItemDoc = {
        ...item,
        bucket: nextBucket || item.bucket,
        uncertain: false,
        confirmed: true,
      };
      const saved = await adminSaveCatalogItem(updated, false);
      const nextList = catalogItems.map((x) => (x.id === saved.id ? saved : x));
      setCatalogItems(nextList);
      onCatalogUpdated?.(nextList);
      onToast(`✅ "${saved.name}" নিশ্চিত হয়েছে`);
    } catch {
      onToast('আইটেম আপডেট করা যায়নি');
    } finally {
      setBusyId(null);
    }
  };

  const handleAddCatalogItem = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = newCatName.trim();
    if (!cleanName) {
      onToast('আইটেমের নাম দিন');
      return;
    }
    setBusyId('catalog_add');
    try {
      const aliases = newCatAliases
        .split(',')
        .map((a) => a.trim())
        .filter(Boolean);
      const saved = await adminSaveCatalogItem(
        {
          id: `cat_custom_${makeId()}`,
          name: cleanName,
          aliases,
          bucket: newCatBucket,
          uncertain: false,
          confirmed: true,
          source: 'admin',
        },
        true,
      );
      const nextList = [saved, ...catalogItems];
      setCatalogItems(nextList);
      onCatalogUpdated?.(nextList);
      setNewCatName('');
      setNewCatAliases('');
      onToast(`✅ "${saved.name}" ক্যাটালগে যোগ হয়েছে`);
    } catch {
      onToast('আইটেম যোগ করা যায়নি');
    } finally {
      setBusyId(null);
    }
  };

  const handleDeleteCatalogItem = async (item: CatalogItemDoc) => {
    setBusyId(item.id);
    try {
      await adminDeleteCatalogItem(item.id);
      const nextList = catalogItems.filter((x) => x.id !== item.id);
      setCatalogItems(nextList);
      onCatalogUpdated?.(nextList);
      onToast(`"${item.name}" মুছে ফেলা হয়েছে`);
    } catch {
      onToast('মুছে ফেলা যায়নি');
    } finally {
      setBusyId(null);
    }
  };

  const uncertainCatalogCount = catalogItems.filter((x) => x.uncertain).length;
  const catQ = catalogSearch.trim().toLowerCase();
  const filteredCatalog = catalogItems.filter((x) => {
    if (catalogFilter === 'uncertain' && !x.uncertain) return false;
    if (
      (catalogFilter === 'product' || catalogFilter === 'personal' || catalogFilter === 'ask') &&
      x.bucket !== catalogFilter
    ) {
      return false;
    }
    if (!catQ) return true;
    return (
      x.name.toLowerCase().includes(catQ) ||
      x.aliases.some((a) => a.toLowerCase().includes(catQ))
    );
  });

  const pendingPayments = payments.filter((p) => p.status === 'pending');
  const allPastPayments = payments.filter((p) => p.status !== 'pending');
  const filteredHistory = filterPaymentHistory(payments, historyFilter, historySearch);

  return (
    <>
      <div className="ov open" role="dialog" aria-modal="true" aria-label="অ্যাডমিন প্যানেল">
        <div className="bk" onClick={onClose} />
        <div className="sh" style={{ maxHeight: '94vh' }}>
          <div className="sh-h">
            <b>অ্যাডমিন প্যানেল</b>
            <button type="button" aria-label="বন্ধ করুন" onClick={onClose}>
              ✕
            </button>
          </div>

          <div className="tabs">
            <button
              type="button"
              className={tab === 'payments' ? 'on' : ''}
              onClick={() => setTab('payments')}
            >
              পেমেন্ট ({tb(pendingPayments.length)})
            </button>
            <button
              type="button"
              className={tab === 'history' ? 'on' : ''}
              onClick={() => setTab('history')}
            >
              হিস্ট্রি
            </button>
            <button
              type="button"
              className={tab === 'users' ? 'on' : ''}
              onClick={() => setTab('users')}
            >
              ব্যবহারকারী
            </button>
            <button
              type="button"
              className={tab === 'catalog' ? 'on' : ''}
              onClick={() => setTab('catalog')}
            >
              ক্যাটালগ{uncertainCatalogCount > 0 ? ` (${tb(uncertainCatalogCount)})` : ''}
            </button>
            <button
              type="button"
              className={tab === 'config' ? 'on' : ''}
              onClick={() => setTab('config')}
            >
              কনফিগ
            </button>
          </div>

          {tab === 'payments' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
              <h3>অপেক্ষমাণ পেমেন্ট ({tb(pendingPayments.length)})</h3>
              {pendingPayments.length === 0 && (
                <p className="mu c">কোনো অপেক্ষমাণ পেমেন্ট নেই</p>
              )}
              {pendingPayments.map((p) => {
                const emailSent = p.emailStatus === 'sent';
                const emailLabel = emailSent ? 'ইমেইল পাঠানো হয়েছে' : 'ইমেইল যায়নি';
                return (
                  <div key={p.id} className="card">
                    <div className="rw">
                      <b>
                        {p.userName} ({p.shopName})
                      </b>
                      <span className="bg">{money(p.amount)}</span>
                    </div>
                    <small className="mu" style={{ lineHeight: 1.55 }}>
                      অ্যাপ ইমেইল: <b>{p.userEmail || '—'}</b>
                      <br />
                      গ্রাহকের মোবাইল: <b>{p.userPhone ? tb(p.userPhone) : 'দেওয়া হয়নি'}</b>
                      <br />
                      প্রেরকের বিকাশ: <b>{tb(p.senderBkash)}</b> · TrxID: <b>{p.trxId}</b>
                      <br />
                      প্ল্যান: <b>{p.plan || 'মাসিক প্ল্যান (৩০ দিন)'}</b>
                      <br />
                      অনুরোধের সময়: {formatDhakaDateTime(p.createdAtMs)}
                      <br />
                      বর্তমান মেয়াদ:{' '}
                      {p.currentExpiryMs && p.currentExpiryMs > 0
                        ? formatDhakaDateTime(p.currentExpiryMs)
                        : 'নেই'}
                      <br />
                      Payment ID: <code>{p.id}</code>
                    </small>

                    <div className="rw">
                      <span className={`bg ${emailSent ? '' : 'lw'}`} title={p.emailError || ''}>
                        {emailLabel}
                      </span>
                      <button
                        type="button"
                        className="chip"
                        disabled={resendingId === p.id}
                        onClick={() => void handleResendEmail(p.id)}
                      >
                        {resendingId === p.id ? 'পাঠানো হচ্ছে…' : 'আবার পাঠান'}
                      </button>
                    </div>

                    {rejectingId === p.id ? (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', marginTop: '6px' }}>
                        <VoiceInput
                          voiceLabel="বাতিলের কারণ"
                          placeholder="বাতিলের কারণ লিখুন (বাধ্যতামূলক)"
                          value={rejectReason}
                          onValueChange={setRejectReason}
                          disabled={busyId === p.id}
                        />
                        <div className="grid">
                          <button
                            type="button"
                            className="btn o"
                            disabled={busyId === p.id || !rejectReason.trim()}
                            onClick={() => requestReject(p)}
                          >
                            নিশ্চিত করে বাতিল করুন
                          </button>
                          <button
                            type="button"
                            className="btn l"
                            disabled={busyId === p.id}
                            onClick={() => {
                              setRejectingId(null);
                              setRejectReason('');
                            }}
                          >
                            ফিরে যান
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="grid">
                        <button
                          type="button"
                          className="btn"
                          disabled={busyId === p.id}
                          onClick={() => requestApprove(p)}
                        >
                          অনুমোদন (+৩০ দিন)
                        </button>
                        <button
                          type="button"
                          className="btn r"
                          disabled={busyId === p.id}
                          onClick={() => {
                            setRejectingId(p.id);
                            setRejectReason('');
                          }}
                        >
                          বাতিল
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {tab === 'history' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
              <VoiceInput
                voiceLabel="পেমেন্ট হিস্ট্রি খুঁজুন"
                placeholder="TrxID, প্রেরকের বিকাশ বা গ্রাহকের নাম খুঁজুন…"
                value={historySearch}
                onValueChange={setHistorySearch}
              />
              <div className="chips">
                {([
                  ['all', `সব (${tb(allPastPayments.length)})`],
                  [
                    'approved',
                    `অনুমোদিত (${tb(allPastPayments.filter((x) => x.status === 'approved').length)})`,
                  ],
                  [
                    'rejected',
                    `বাতিল (${tb(allPastPayments.filter((x) => x.status === 'rejected').length)})`,
                  ],
                ] as const).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    className={`chip ${historyFilter === key ? 'on' : ''}`}
                    onClick={() => setHistoryFilter(key)}
                  >
                    {label}
                  </button>
                ))}
              </div>

              {filteredHistory.length === 0 ? (
                <p className="mu c">কোনো পেমেন্ট হিস্ট্রি পাওয়া যায়নি</p>
              ) : (
                filteredHistory.map((p) => (
                  <div key={p.id} className="card">
                    <div className="rw">
                      <b>
                        {p.userName} ({p.shopName})
                      </b>
                      <span className={`bg ${p.status === 'rejected' ? 'lw' : ''}`}>
                        {p.status === 'approved' ? 'অনুমোদিত' : 'বাতিল'}
                      </span>
                    </div>
                    <small className="mu" style={{ lineHeight: 1.5 }}>
                      TrxID: <b>{p.trxId}</b> · বিকাশ: <b>{tb(p.senderBkash)}</b> · {money(p.amount)}
                      <br />
                      ইমেইল: {p.userEmail} {p.userPhone ? `· মোবাইল: ${tb(p.userPhone)}` : ''}
                      <br />
                      তারিখ: {formatDhakaDateTime(p.createdAtMs)}
                      {p.adminNote ? (
                        <>
                          <br />
                          নোট: <b>{p.adminNote}</b>
                        </>
                      ) : null}
                      {p.approvedBy ? (
                        <>
                          <br />
                          যাচাইকারী: {p.approvedBy}
                        </>
                      ) : null}
                    </small>
                  </div>
                ))
              )}
            </div>
          )}

          {tab === 'users' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
              <div className="tb">
                <VoiceInput
                  voiceLabel="ব্যবহারকারী খুঁজুন"
                  placeholder="নাম, দোকান, ইমেইল বা ফোন খুঁজুন…"
                  value={search}
                  onValueChange={setSearch}
                />
                <button type="button" className="btn l" onClick={loadUsers} disabled={loadingUsers}>
                  রিফ্রেশ
                </button>
              </div>
              {loadingUsers && <p className="mu c">লোড হচ্ছে…</p>}
              {!loadingUsers && filteredUsers.length === 0 && (
                <p className="mu c">কোনো ব্যবহারকারী পাওয়া যায়নি</p>
              )}
              {filteredUsers.map((row) => {
                const isActive =
                  row.sub &&
                  (row.sub.status === 'active' || row.sub.status === 'trial') &&
                  row.sub.expiryMs > Date.now();
                return (
                  <div key={row.profile.uid} className="card">
                    <div className="rw">
                      <b>
                        {row.profile.name} — {row.profile.biz}
                      </b>
                      <span className={`bg ${isActive ? '' : 'lw'}`}>
                        {row.sub?.status === 'trial'
                          ? 'ট্রায়াল'
                          : row.sub?.status === 'active'
                            ? 'সক্রিয়'
                            : row.sub?.status === 'cancelled'
                              ? 'বাতিল'
                              : 'মেয়াদ শেষ'}
                      </span>
                    </div>
                    <small className="mu">
                      {row.profile.email} · {tb(row.profile.ph || 'ফোন নেই')}
                      <br />
                      মেয়াদ: {row.sub ? formatBnDate(row.sub.expiryMs) : 'নেই'}
                    </small>
                    <div className="grid">
                      <button
                        type="button"
                        className="btn"
                        disabled={busyId === row.profile.uid}
                        onClick={() => handleExtendUser(row)}
                      >
                        +৩০ দিন বাড়ান
                      </button>
                      <button
                        type="button"
                        className="btn r"
                        disabled={busyId === row.profile.uid}
                        onClick={() => requestSetStatus(row, 'cancelled')}
                      >
                        বন্ধ করুন
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {tab === 'catalog' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
              <div className="card">
                <div className="rw">
                  <div>
                    <b>শেয়ার্ড আইটেম ক্যাটালগ</b>
                    <small className="mu" style={{ display: 'block' }}>
                      মোট {tb(catalogItems.length)}টি · অনিশ্চিত {tb(uncertainCatalogCount)}টি ·{' '}
                      {catalogFromDb ? 'Firestore সিঙ্কড' : 'লোকাল JSON'}
                    </small>
                  </div>
                  <button
                    type="button"
                    className="chip on"
                    style={{ minHeight: '44px' }}
                    disabled={busyId === 'catalog_import'}
                    onClick={() => void handleImportCatalogToFirestore()}
                  >
                    {busyId === 'catalog_import' ? 'ইমপোর্ট হচ্ছে…' : 'JSON সিঙ্ক'}
                  </button>
                </div>
              </div>

              <form onSubmit={handleAddCatalogItem} className="card">
                <b style={{ fontSize: '14px' }}>+ নতুন আইটেম যোগ করুন</b>
                <div className="grid">
                  <VoiceInput
                    voiceLabel="আইটেমের নাম"
                    placeholder="নাম (যেমন: ব্রেক কেবল)"
                    value={newCatName}
                    onValueChange={setNewCatName}
                  />
                  <VoiceInput
                    voiceLabel="অন্যান্য নাম"
                    placeholder="উপনাম কমা দিয়ে (ঐচ্ছিক)"
                    value={newCatAliases}
                    onValueChange={setNewCatAliases}
                  />
                </div>
                <div className="chips" style={{ marginTop: 0 }}>
                  {([
                    ['product', 'বিক্রির পণ্য'],
                    ['personal', 'ব্যক্তিগত'],
                    ['ask', 'জিজ্ঞাসা (ask)'],
                  ] as const).map(([bk, lbl]) => (
                    <button
                      key={bk}
                      type="button"
                      className={`chip ${newCatBucket === bk ? 'on' : ''}`}
                      style={{ minHeight: '40px' }}
                      onClick={() => setNewCatBucket(bk)}
                    >
                      {lbl}
                    </button>
                  ))}
                  <button
                    type="submit"
                    className="btn"
                    style={{ width: 'auto', padding: '8px 14px', minHeight: '40px' }}
                    disabled={busyId === 'catalog_add'}
                  >
                    যোগ করুন
                  </button>
                </div>
              </form>

              <VoiceInput
                voiceLabel="ক্যাটালগ খুঁজুন"
                placeholder="আইটেম বা উপনাম খুঁজুন…"
                value={catalogSearch}
                onValueChange={setCatalogSearch}
              />

              <div className="chips">
                {([
                  ['uncertain', `অনিশ্চিত (${tb(uncertainCatalogCount)})`],
                  ['all', `সব (${tb(catalogItems.length)})`],
                  ['product', 'পণ্য'],
                  ['personal', 'ব্যক্তিগত'],
                  ['ask', 'জিজ্ঞাসা'],
                ] as const).map(([fk, fl]) => (
                  <button
                    key={fk}
                    type="button"
                    className={`chip ${catalogFilter === fk ? 'on' : ''}`}
                    style={{ minHeight: '40px' }}
                    onClick={() => setCatalogFilter(fk)}
                  >
                    {fl}
                  </button>
                ))}
              </div>

              {catalogLoading ? (
                <p className="mu c">ক্যাটালগ লোড হচ্ছে…</p>
              ) : filteredCatalog.length === 0 ? (
                <p className="mu c">এই ফিল্টারে কোনো আইটেম নেই</p>
              ) : (
                filteredCatalog.slice(0, 60).map((item) => (
                  <div
                    key={item.id}
                    className="card"
                    style={
                      item.uncertain
                        ? { background: '#fff9ef', borderColor: '#f5cfa8' }
                        : undefined
                    }
                  >
                    <div className="rw" style={{ gap: '8px' }}>
                      <div style={{ flex: 1 }}>
                        <b>{item.name}</b>
                        {item.uncertain && (
                          <span className="bg lw" style={{ marginLeft: '6px' }}>
                            অনিশ্চিত
                          </span>
                        )}
                        {item.aliases.length > 0 && (
                          <small className="mu" style={{ display: 'block', marginTop: '2px' }}>
                            উপনাম: {item.aliases.join(', ')}
                          </small>
                        )}
                      </div>
                      <button
                        type="button"
                        className="x"
                        style={{ minWidth: '44px', minHeight: '44px' }}
                        aria-label={`মুছুন ${item.name}`}
                        disabled={busyId === item.id}
                        onClick={() => void handleDeleteCatalogItem(item)}
                      >
                        ✕
                      </button>
                    </div>
                    <div className="chips" style={{ marginTop: '4px' }}>
                      {([
                        ['product', 'বিক্রির পণ্য', '#0A5E2F'],
                        ['personal', 'ব্যক্তিগত', '#6D28D9'],
                        ['ask', 'জিজ্ঞাসা', '#B45309'],
                      ] as const).map(([bk, lbl, col]) => {
                        const active = item.bucket === bk;
                        return (
                          <button
                            key={bk}
                            type="button"
                            className={`chip ${active ? 'on' : ''}`}
                            style={{
                              minHeight: '40px',
                              fontSize: '12px',
                              ...(active ? { background: col, borderColor: col, color: '#fff' } : {}),
                            }}
                            disabled={busyId === item.id}
                            onClick={() => void handleConfirmCatalogItem(item, bk)}
                          >
                            {lbl}
                          </button>
                        );
                      })}
                      {item.uncertain && (
                        <button
                          type="button"
                          className="btn"
                          style={{
                            width: 'auto',
                            padding: '8px 12px',
                            minHeight: '40px',
                            fontSize: '12.5px',
                          }}
                          disabled={busyId === item.id}
                          onClick={() => void handleConfirmCatalogItem(item)}
                        >
                          ✔ নিশ্চিত করুন
                        </button>
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>
          )}

          {tab === 'config' && (
            <form onSubmit={handleSaveConfig} className="card">
              <label>
                অ্যাডমিন ইমেইল
                <VoiceInput
                  voiceLabel="অ্যাডমিন ইমেইল"
                  voiceMode="email"
                  type="email"
                  value={cfgForm.adminEmail}
                  onValueChange={(val) => setCfgForm({ ...cfgForm, adminEmail: val })}
                />
              </label>
              <div className="grid">
                <label>
                  মাসিক ফি (৳)
                  <VoiceInput
                    voiceLabel="মাসিক ফি"
                    voiceMode="number"
                    type="number"
                    inputMode="numeric"
                    value={cfgForm.price}
                    onValueChange={(val) => setCfgForm({ ...cfgForm, price: Number(val) })}
                  />
                </label>
                <label>
                  ট্রায়াল দিন
                  <VoiceInput
                    voiceLabel="ট্রায়াল দিন"
                    voiceMode="number"
                    type="number"
                    inputMode="numeric"
                    value={cfgForm.trialDays}
                    onValueChange={(val) => setCfgForm({ ...cfgForm, trialDays: Number(val) })}
                  />
                </label>
              </div>
              <label>
                বিকাশ নম্বর (পেমেন্ট গ্রহণের জন্য)
                <VoiceInput
                  voiceLabel="বিকাশ নম্বর"
                  voiceMode="phone"
                  inputMode="numeric"
                  value={cfgForm.bkashNumber}
                  onValueChange={(val) => setCfgForm({ ...cfgForm, bkashNumber: val })}
                />
              </label>
              <label>
                সাপোর্ট WhatsApp নম্বর (দেশের কোডসহ, যেমন +8801603754655)
                <VoiceInput
                  voiceLabel="WhatsApp নম্বর"
                  voiceMode="phone"
                  type="tel"
                  value={cfgForm.whatsappNumber}
                  onValueChange={(val) => setCfgForm({ ...cfgForm, whatsappNumber: val })}
                />
              </label>
              <label>
                ব্যাকএন্ড AI রেট লিমিট (প্রতি মিনিট / ইউজার)
                <VoiceInput
                  voiceLabel="AI রেট লিমিট"
                  voiceMode="number"
                  type="number"
                  inputMode="numeric"
                  value={cfgForm.rateLimitPerMin}
                  onValueChange={(val) =>
                    setCfgForm({ ...cfgForm, rateLimitPerMin: Number(val) })
                  }
                />
              </label>
              <label
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: '10px',
                  color: 'var(--t)',
                  cursor: 'pointer',
                  minHeight: '44px',
                }}
              >
                <input
                  type="checkbox"
                  checked={cfgForm.notifyCustomerEmail !== false}
                  onChange={(e) =>
                    setCfgForm({ ...cfgForm, notifyCustomerEmail: e.target.checked })
                  }
                  style={{ width: '20px', height: '20px' }}
                />
                <span>গ্রাহককে অনুমোদন/বাতিলের ইমেইল পাঠান (ঐচ্ছিক)</span>
              </label>
              <button type="submit" className="btn" disabled={busyId === 'config'}>
                {busyId === 'config' ? 'সেভ হচ্ছে…' : 'কনফিগ সেভ করুন'}
              </button>
            </form>
          )}
        </div>
      </div>

      {confirmState && (
        <ConfirmSheet
          title={confirmState.title}
          message={confirmState.message}
          confirmLabel={confirmState.confirmLabel}
          tone={confirmState.tone}
          busy={Boolean(busyId)}
          zIndex={30}
          onCancel={() => {
            if (!busyId) setConfirmState(null);
          }}
          onConfirm={() => {
            void confirmState.run().finally(() => setConfirmState(null));
          }}
        />
      )}
    </>
  );
};
