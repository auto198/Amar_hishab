import React, { useEffect, useMemo, useRef, useState } from 'react';
import type {
  AppData,
  Debt,
  DebtType,
  ExpenseCategory,
  FormDraft,
  FormIntent,
  Product,
  Transaction,
} from '../types';
import {
  clamp,
  computeSaleCogsSnapshot,
  DEBT_TYPE_LABELS,
  getEffectiveDebtType,
  normalizePersonKey,
  PAY_DEBT_TYPES,
  planDebtPayment,
  RECEIVE_DEBT_TYPES,
  round2,
} from '../utils/accounting';
import { day, evalCalcExpr, money, parseNumInput, tb, TY } from '../utils/bengali';
import { guessExpenseCategory, RUNNING_EXPENSE_CATEGORIES } from '../utils/categories';
import { Ico } from './Icons';
import { VoiceInput } from './VoiceField';

export function cropPhotoFile(file: File, onReady: (dataUrl: string) => void) {
  const reader = new FileReader();
  reader.onload = () => {
    const img = new Image();
    img.onload = () => {
      const c = document.createElement('canvas');
      const s = Math.min(img.width, img.height);
      const z = 200;
      c.width = c.height = z;
      c.getContext('2d')?.drawImage(img, (img.width - s) / 2, (img.height - s) / 2, s, s, 0, 0, z, z);
      onReady(c.toDataURL('image/jpeg', 0.7));
    };
    img.src = String(reader.result || '');
  };
  reader.readAsDataURL(file);
}

interface FormSheetProps {
  initialDraft: FormDraft;
  editingProductId?: string;
  editingTx?: Transaction | null;
  prods: Product[];
  onClose: () => void;
  onCommit: (draft: FormDraft, editingProductId?: string, editingTx?: Transaction | null) => void;
}

export const FormSheet: React.FC<FormSheetProps> = ({
  initialDraft,
  editingProductId,
  editingTx,
  prods,
  onClose,
  onCommit,
}) => {
  const [draft, setDraft] = useState<FormDraft>(() => ({
    ...initialDraft,
    date: initialDraft.date || editingTx?.date || day(),
    debtType:
      initialDraft.debtType ||
      (initialDraft.type === 'receive'
        ? 'loan_given'
        : initialDraft.type === 'pay'
          ? 'loan_taken'
          : undefined),
  }));
  const [amtStr, setAmtStr] = useState(() => (initialDraft.amt ? String(initialDraft.amt) : ''));
  const [qtyStr, setQtyStr] = useState(() => (initialDraft.qty ? String(initialDraft.qty) : '1'));
  const [costStr, setCostStr] = useState(() => (initialDraft.cost ? String(initialDraft.cost) : ''));
  const [priceStr, setPriceStr] = useState(() =>
    initialDraft.price ? String(initialDraft.price) : '',
  );
  const [paidNowStr, setPaidNowStr] = useState(() =>
    initialDraft.paidNow !== undefined ? String(initialDraft.paidNow) : '',
  );
  const [useFullPay, setUseFullPay] = useState(
    initialDraft.paidNow === undefined,
  );
  const [catTouched, setCatTouched] = useState(Boolean(editingTx?.cat));

  useEffect(() => {
    setDraft({
      ...initialDraft,
      date: initialDraft.date || editingTx?.date || day(),
      debtType:
        initialDraft.debtType ||
        (initialDraft.type === 'receive'
          ? 'loan_given'
          : initialDraft.type === 'pay'
            ? 'loan_taken'
            : undefined),
    });
    setAmtStr(initialDraft.amt ? String(initialDraft.amt) : '');
    setQtyStr(initialDraft.qty ? String(initialDraft.qty) : '1');
    setCostStr(initialDraft.cost ? String(initialDraft.cost) : '');
    setPriceStr(initialDraft.price ? String(initialDraft.price) : '');
    setPaidNowStr(initialDraft.paidNow !== undefined ? String(initialDraft.paidNow) : '');
    setUseFullPay(initialDraft.paidNow === undefined);
    setCatTouched(Boolean(editingTx?.cat));
  }, [initialDraft, editingTx]);

  const ty = draft.type;
  const chips: FormIntent[] = editingTx
    ? [editingTx.type]
    : ty === 'prod'
      ? ['prod']
      : ['income', 'expense', 'receive', 'pay', 'buy', ...(prods.length ? (['sale'] as const) : [])];

  const selectedProduct = prods.find((p) => p.id === draft.pid) || prods[0];
  const qtyNum = Math.max(0, parseNumInput(qtyStr) || 1);
  const amtNum = Math.max(0, parseNumInput(amtStr));
  const costNum = Math.max(0, parseNumInput(costStr));
  const priceNum = Math.max(0, parseNumInput(priceStr));

  const saleTotal =
    ty === 'sale' && selectedProduct
      ? amtNum > 0
        ? amtNum
        : round2(selectedProduct.price * qtyNum)
      : amtNum;
  const buyTotal = round2(qtyNum * costNum);

  const saleCogsSnap =
    ty === 'sale' && selectedProduct
      ? computeSaleCogsSnapshot(selectedProduct, qtyNum)
      : { cogsPerUnit: null, totalCogs: null, costUnknown: true };

  const activeDebtType: DebtType =
    draft.debtType &&
    ((ty === 'receive' && RECEIVE_DEBT_TYPES.includes(draft.debtType)) ||
      (ty === 'pay' && PAY_DEBT_TYPES.includes(draft.debtType)))
      ? draft.debtType
      : ty === 'pay'
        ? 'loan_taken'
        : 'loan_given';

  const handleSaveClick = () => {
    const paidNowVal =
      ty === 'buy'
        ? useFullPay
          ? buyTotal
          : clamp(parseNumInput(paidNowStr), 0, buyTotal)
        : ty === 'sale'
          ? useFullPay
            ? saleTotal
            : clamp(parseNumInput(paidNowStr), 0, saleTotal)
          : undefined;

    onCommit(
      {
        ...draft,
        amt: ty === 'sale' ? saleTotal : amtNum,
        qty: qtyNum,
        cost: costNum,
        price: priceNum,
        debtType: ty === 'receive' || ty === 'pay' ? activeDebtType : draft.debtType,
        paidNow: paidNowVal,
      },
      editingProductId,
      editingTx,
    );
  };

  const intentLabel = (k: FormIntent): string => (k === 'income' ? 'অন্যান্য আয়' : TY[k]);

  return (
    <div
      className="ov open"
      role="dialog"
      aria-modal="true"
      aria-label={editingTx ? 'লেনদেন এডিট' : 'দেখে নিন'}
    >
      <div className="bk" onClick={onClose} />
      <div className="sh">
        <div className="sh-h">
          <b>{editingTx ? 'লেনদেন এডিট' : 'দেখে নিন'}</b>
          <button type="button" aria-label="বন্ধ করুন" onClick={onClose}>
            ✕
          </button>
        </div>

        {draft.heard && <div className="heard">🎙️ আপনি বলেছেন: “{draft.heard}”</div>}

        {!editingTx && (
          <div className="chips">
            {chips.map((k) => (
              <button
                key={k}
                type="button"
                className={`chip ${k === ty ? 'on' : ''}`}
                style={{ minHeight: '44px' }}
                onClick={() =>
                  setDraft((prev) => ({
                    ...prev,
                    type: k,
                    debtType:
                      k === 'receive'
                        ? 'loan_given'
                        : k === 'pay'
                          ? 'loan_taken'
                          : prev.debtType,
                  }))
                }
              >
                {intentLabel(k)}
              </button>
            ))}
          </div>
        )}

        {(ty === 'income' || ty === 'expense') && (
          <>
            <div className="grid">
              <label>
                টাকা
                <VoiceInput
                  voiceLabel="টাকা"
                  voiceMode="number"
                  inputMode="decimal"
                  value={amtStr}
                  placeholder="০"
                  onValueChange={setAmtStr}
                />
              </label>
              <label>
                তারিখ
                <VoiceInput
                  voiceLabel="তারিখ"
                  type="date"
                  value={draft.date || day()}
                  onValueChange={(val) => setDraft({ ...draft, date: val || day() })}
                />
              </label>
            </div>
            <label>
              {ty === 'income' ? 'কিসের অন্যান্য আয়?' : 'কিসের খরচ?'}
              <VoiceInput
                voiceLabel={ty === 'income' ? 'আয়ের বিবরণ' : 'খরচের বিবরণ'}
                value={draft.note}
                placeholder={ty === 'income' ? 'যেমন: সার্ভিসিং / কমিশন' : 'যেমন: বিদ্যুৎ বিল / নাস্তা'}
                onValueChange={(val) => {
                  setDraft((prev) => ({
                    ...prev,
                    note: val,
                    ...(ty === 'expense' && !catTouched ? { cat: guessExpenseCategory(val) } : {}),
                  }));
                }}
              />
            </label>
            {ty === 'expense' && (
              <>
                <label>
                  খরচের খাত
                  <select
                    value={
                      RUNNING_EXPENSE_CATEGORIES.includes(
                        (draft.cat || guessExpenseCategory(draft.note, editingTx?.k)) as ExpenseCategory,
                      )
                        ? draft.cat || guessExpenseCategory(draft.note, editingTx?.k)
                        : 'অন্যান্য'
                    }
                    onChange={(e) => {
                      setCatTouched(true);
                      setDraft({ ...draft, cat: e.target.value as ExpenseCategory });
                    }}
                  >
                    {RUNNING_EXPENSE_CATEGORIES.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </label>
                <label
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: '10px',
                    minHeight: '44px',
                    padding: '6px 10px',
                    background: draft.personal ? '#F3E8FF' : '#f7faf8',
                    border: `1px solid ${draft.personal ? '#D8B4FE' : 'var(--ln)'}`,
                    borderRadius: '10px',
                    cursor: 'pointer',
                  }}
                >
                  <input
                    type="checkbox"
                    checked={Boolean(draft.personal)}
                    onChange={(e) => setDraft({ ...draft, personal: e.target.checked })}
                    style={{ width: '20px', height: '20px' }}
                  />
                  <span style={{ fontSize: '14px', color: draft.personal ? '#6D28D9' : 'var(--t)', fontWeight: 600 }}>
                    ব্যক্তিগত খরচ (পরিবার / নিজের — দোকানের খরচ নয়)
                  </span>
                </label>
                <div className="info">
                  পণ্য ক্রয় খরচে যোগ হয় না — পণ্য কিনতে উপরের “পণ্য কেনা” ট্যাব ব্যবহার করুন।
                </div>
              </>
            )}
          </>
        )}

        {(ty === 'receive' || ty === 'pay') && (
          <>
            <div
              role="group"
              aria-label="বাকির ধরন"
              style={{ display: 'flex', flexDirection: 'column', gap: '5px' }}
            >
              <span style={{ fontSize: '14px', color: 'var(--m)' }}>বাকির ধরন</span>
              <div className="chips" style={{ marginTop: '2px' }}>
                {(ty === 'receive' ? RECEIVE_DEBT_TYPES : PAY_DEBT_TYPES).map((dtKey) => (
                  <button
                    key={dtKey}
                    type="button"
                    className={`chip ${activeDebtType === dtKey ? 'on' : ''}`}
                    style={{ minHeight: '44px' }}
                    onClick={() => setDraft((prev) => ({ ...prev, debtType: dtKey }))}
                  >
                    {DEBT_TYPE_LABELS[dtKey]}
                  </button>
                ))}
              </div>
            </div>

            <label>
              {ty === 'receive' ? 'কার কাছে পাবেন?' : 'কাকে দিতে হবে?'}
              <VoiceInput
                voiceLabel="ব্যক্তির নাম"
                value={draft.person}
                placeholder="নাম"
                onValueChange={(val) => setDraft({ ...draft, person: val })}
              />
            </label>

            <div className="grid">
              <label>
                টাকা
                <VoiceInput
                  voiceLabel="টাকা"
                  voiceMode="number"
                  inputMode="decimal"
                  value={amtStr}
                  placeholder="০"
                  onValueChange={setAmtStr}
                />
              </label>
              <label>
                তারিখ
                <VoiceInput
                  voiceLabel="তারিখ"
                  type="date"
                  value={draft.date || day()}
                  onValueChange={(val) => setDraft({ ...draft, date: val || day() })}
                />
              </label>
            </div>

            {activeDebtType === 'expense_payable' && (
              <label>
                খরচের খাত (পরিশোধ করলে খরচে যোগ হবে)
                <select
                  value={draft.cat || 'অন্যান্য'}
                  onChange={(e) =>
                    setDraft({ ...draft, cat: e.target.value as ExpenseCategory })
                  }
                >
                  {RUNNING_EXPENSE_CATEGORIES.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </label>
            )}

            <div className="info">
              {activeDebtType === 'service_receivable'
                ? 'এই পাওনা আদায় করলে সেদিন “অন্যান্য আয়” হিসেবে যোগ হবে।'
                : activeDebtType === 'sale_receivable'
                  ? 'বাকি বিক্রির টাকা আদায় হলে কেনা খরচ বাদে লাভটুকু আয়ে যোগ হবে।'
                  : activeDebtType === 'expense_payable'
                    ? 'এই বকেয়া খরচ পরিশোধ করলে সেদিন খরচে যোগ হবে।'
                    : activeDebtType === 'purchase_payable'
                      ? 'মহাজনের ক্রয় বাকি শোধ করলে খরচে যোগ হয় না।'
                      : 'নগদ ধার আদায়/শোধ করলে আয় বা খরচে যোগ হয় না।'}
            </div>

            <label>
              মোবাইল নম্বর (ঐচ্ছিক)
              <VoiceInput
                voiceLabel="মোবাইল নম্বর"
                voiceMode="phone"
                inputMode="numeric"
                value={draft.phone}
                placeholder="01XXXXXXXXX"
                onValueChange={(val) => setDraft({ ...draft, phone: val })}
              />
            </label>
            <label>
              ছবি (ঐচ্ছিক)
              <div style={{ display: 'flex', gap: '10px', alignItems: 'center' }}>
                {draft.photo && <img className="avt" src={draft.photo} alt="কাস্টমারের ছবি" />}
                <input
                  type="file"
                  accept="image/*"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) cropPhotoFile(f, (photo) => setDraft((prev) => ({ ...prev, photo })));
                  }}
                />
              </div>
            </label>
            <label>
              বিবরণ (ঐচ্ছিক)
              <VoiceInput
                voiceLabel="বিবরণ"
                value={draft.note}
                onValueChange={(val) => setDraft({ ...draft, note: val })}
              />
            </label>
          </>
        )}

        {ty === 'sale' && selectedProduct && (
          <>
            <label>
              পণ্য
              <select
                value={selectedProduct.id}
                onChange={(e) => setDraft({ ...draft, pid: e.target.value })}
              >
                {prods.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} (স্টক {tb(p.qty)})
                  </option>
                ))}
              </select>
            </label>
            <div className="grid">
              <label>
                কয় পিস
                <VoiceInput
                  voiceLabel="পরিমাণ"
                  voiceMode="number"
                  inputMode="decimal"
                  value={qtyStr}
                  onValueChange={setQtyStr}
                />
              </label>
              <label>
                মোট কত টাকায়
                <VoiceInput
                  voiceLabel="মোট টাকা"
                  voiceMode="number"
                  inputMode="decimal"
                  value={amtStr}
                  placeholder={tb(selectedProduct.price * qtyNum)}
                  onValueChange={setAmtStr}
                />
              </label>
            </div>

            <div className="chips">
              <button
                type="button"
                className={`chip ${useFullPay ? 'on' : ''}`}
                style={{ minHeight: '44px' }}
                onClick={() => setUseFullPay(true)}
              >
                পুরোটা নগদ
              </button>
              <button
                type="button"
                className={`chip ${!useFullPay ? 'on' : ''}`}
                style={{ minHeight: '44px' }}
                onClick={() => {
                  setUseFullPay(false);
                  if (!paidNowStr) setPaidNowStr('0');
                }}
              >
                বাকি / আংশিক
              </button>
            </div>

            {!useFullPay && (
              <div className="grid">
                <label>
                  নগদ আদায়
                  <VoiceInput
                    voiceLabel="নগদ আদায়"
                    voiceMode="number"
                    inputMode="decimal"
                    value={paidNowStr}
                    placeholder="০"
                    onValueChange={setPaidNowStr}
                  />
                </label>
                <label>
                  কাস্টমার (আবশ্যক)
                  <VoiceInput
                    voiceLabel="কাস্টমারের নাম"
                    value={draft.person}
                    placeholder="নাম"
                    onValueChange={(val) => setDraft({ ...draft, person: val })}
                  />
                </label>
              </div>
            )}

            <div
              className="info"
              style={
                saleCogsSnap.costUnknown ? { background: '#fff0ea', color: '#9c4308' } : undefined
              }
            >
              মোট বিক্রি: <b>{money(saleTotal)}</b> · খরচ(COGS):{' '}
              {saleCogsSnap.costUnknown || saleCogsSnap.totalCogs === null
                ? '⚠ অজানা (লাভ ০ ধরা হবে)'
                : `${money(saleCogsSnap.totalCogs)} · লাভ ${money(round2(saleTotal - saleCogsSnap.totalCogs))}`}
              <br />
              বিক্রির পর স্টক: {tb(Math.max(0, selectedProduct.qty - qtyNum))} পিস
            </div>
          </>
        )}

        {ty === 'buy' && (
          <>
            <label>
              পণ্যের নাম
              <VoiceInput
                voiceLabel="পণ্যের নাম"
                value={draft.name}
                placeholder="যেমন: মটর"
                onValueChange={(val) => setDraft({ ...draft, name: val })}
              />
            </label>
            <div className="grid">
              <label>
                কয় পিস
                <VoiceInput
                  voiceLabel="পরিমাণ"
                  voiceMode="number"
                  inputMode="decimal"
                  value={qtyStr}
                  onValueChange={setQtyStr}
                />
              </label>
              <label>
                প্রতি পিস কেনা দাম
                <VoiceInput
                  voiceLabel="কেনা দাম"
                  voiceMode="number"
                  inputMode="decimal"
                  value={costStr}
                  placeholder="০"
                  onValueChange={setCostStr}
                />
              </label>
            </div>
            <label>
              প্রতি পিস বিক্রি দাম (ঐচ্ছিক)
              <VoiceInput
                voiceLabel="বিক্রি দাম"
                voiceMode="number"
                inputMode="decimal"
                value={priceStr}
                placeholder="০"
                onValueChange={setPriceStr}
              />
            </label>

            <div className="chips">
              <button
                type="button"
                className={`chip ${useFullPay ? 'on' : ''}`}
                style={{ minHeight: '44px' }}
                onClick={() => setUseFullPay(true)}
              >
                নগদ ক্রয়
              </button>
              <button
                type="button"
                className={`chip ${!useFullPay ? 'on' : ''}`}
                style={{ minHeight: '44px' }}
                onClick={() => {
                  setUseFullPay(false);
                  if (!paidNowStr) setPaidNowStr('0');
                }}
              >
                বাকি / আংশিক ক্রয়
              </button>
            </div>

            {!useFullPay && (
              <div className="grid">
                <label>
                  নগদ দিয়েছেন
                  <VoiceInput
                    voiceLabel="নগদ পরিশোধ"
                    voiceMode="number"
                    inputMode="decimal"
                    value={paidNowStr}
                    placeholder="০"
                    onValueChange={setPaidNowStr}
                  />
                </label>
                <label>
                  সাপ্লায়ার (আবশ্যক)
                  <VoiceInput
                    voiceLabel="সাপ্লায়ারের নাম"
                    value={draft.supplier || ''}
                    placeholder="মহাজনের নাম"
                    onValueChange={(val) => setDraft({ ...draft, supplier: val })}
                  />
                </label>
              </div>
            )}

            <div className="info">
              মোট ক্রয় {money(buyTotal)} ({tb(qtyNum)} × {money(costNum)}) · স্টকে যোগ হবে{' '}
              {tb(qtyNum)} পিস
              <br />
              পণ্য ক্রয় খরচে যোগ হয় না — শুধু স্টকে জমা হয়।
            </div>
          </>
        )}

        {ty === 'prod' && (
          <>
            <label>
              পণ্যের নাম
              <VoiceInput
                voiceLabel="পণ্যের নাম"
                value={draft.name}
                placeholder="যেমন: মটর"
                onValueChange={(val) => setDraft({ ...draft, name: val })}
              />
            </label>
            <div className="grid">
              <label>
                স্টকে কত পিস
                <VoiceInput
                  voiceLabel="স্টক পরিমাণ"
                  voiceMode="number"
                  inputMode="decimal"
                  value={qtyStr}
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
                  onValueChange={setPriceStr}
                />
              </label>
            </div>
            <label>
              কেনা দাম (ঐচ্ছিক — না দিলে অজানা থাকবে)
              <VoiceInput
                voiceLabel="কেনা দাম"
                voiceMode="number"
                inputMode="decimal"
                value={costStr}
                onValueChange={setCostStr}
              />
            </label>
          </>
        )}

        <button type="button" className="btn" onClick={handleSaveClick}>
          ✔ সেভ করুন
        </button>
      </div>
    </div>
  );
};

export interface DebtPaySubmitPayload {
  targetDebtId?: string;
  personName?: string;
  typeFilter?: 'business' | 'loan';
  amount: number;
  date: string;
}

export const PayDebtSheet: React.FC<{
  debt: Debt;
  db: AppData;
  onClose: () => void;
  onPay: (payload: DebtPaySubmitPayload) => Promise<void>;
}> = ({ debt, db, onClose, onPay }) => {
  const [amtStr, setAmtStr] = useState('');
  const [date, setDate] = useState(day());
  const [scope, setScope] = useState<'single' | 'fifo'>('single');
  const [typeFilter, setTypeFilter] = useState<'business' | 'loan' | undefined>(undefined);
  const [busy, setBusy] = useState(false);

  const openPersonDebts = useMemo(
    () =>
      db.debts.filter(
        (d) =>
          d.kind === debt.kind &&
          d.amt > d.paid &&
          normalizePersonKey(d.person) === normalizePersonKey(debt.person),
      ),
    [db.debts, debt.kind, debt.person],
  );
  const totalPersonLeft = useMemo(
    () => round2(openPersonDebts.reduce((s, d) => s + Math.max(0, d.amt - d.paid), 0)),
    [openPersonDebts],
  );
  const singleRemaining = round2(Math.max(0, debt.amt - debt.paid));
  const amount = Math.max(0, parseNumInput(amtStr));

  const previewPlan = useMemo(
    () =>
      planDebtPayment({
        debts: db.debts,
        sales: db.sales,
        direction: debt.kind,
        amount: amount > 0 ? amount : scope === 'single' ? singleRemaining : totalPersonLeft,
        date,
        paymentIdPrefix: 'preview',
        targetDebtId: scope === 'single' ? debt.id : undefined,
        personName: scope === 'fifo' ? debt.person : undefined,
        typeFilter,
      }),
    [db.debts, db.sales, debt.kind, debt.id, debt.person, amount, scope, singleRemaining, totalPersonLeft, date, typeFilter],
  );

  const dtLabel = DEBT_TYPE_LABELS[getEffectiveDebtType(debt)];

  const handleSubmit = async () => {
    if (amount <= 0 || previewPlan.needsClarification) return;
    setBusy(true);
    try {
      await onPay({
        targetDebtId: scope === 'single' ? debt.id : undefined,
        personName: scope === 'fifo' ? debt.person : undefined,
        typeFilter,
        amount,
        date,
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="ov open" role="dialog" aria-modal="true" aria-label="পেমেন্ট">
      <div className="bk" onClick={() => !busy && onClose()} />
      <div className="sh">
        <div className="sh-h">
          <b>পেমেন্ট — {debt.person}</b>
          <button type="button" aria-label="বন্ধ করুন" onClick={onClose} disabled={busy}>
            ✕
          </button>
        </div>

        <div className="rw">
          <span className="bg">{dtLabel}</span>
          <small className="mu">
            এই হিসাবে বাকি: <b>{money(singleRemaining)}</b>
          </small>
        </div>

        {openPersonDebts.length > 1 && (
          <div className="tabs">
            <button
              type="button"
              className={scope === 'single' ? 'on' : ''}
              onClick={() => {
                setScope('single');
                setTypeFilter(undefined);
              }}
            >
              শুধু এই হিসাব ({money(singleRemaining)})
            </button>
            <button
              type="button"
              className={scope === 'fifo' ? 'on' : ''}
              onClick={() => {
                setScope('fifo');
                setTypeFilter(undefined);
              }}
            >
              সব একসাথে FIFO ({money(totalPersonLeft)})
            </button>
          </div>
        )}

        <div className="grid">
          <label>
            কত টাকা?
            <VoiceInput
              voiceLabel="টাকা"
              voiceMode="number"
              inputMode="decimal"
              placeholder={tb(singleRemaining)}
              value={amtStr}
              onValueChange={setAmtStr}
            />
          </label>
          <label>
            তারিখ
            <VoiceInput
              voiceLabel="তারিখ"
              type="date"
              value={date}
              onValueChange={(val) => setDate(val || day())}
            />
          </label>
        </div>

        <div className="chips">
          <button
            type="button"
            className="chip"
            style={{ minHeight: '44px' }}
            onClick={() =>
              setAmtStr(String(scope === 'single' ? singleRemaining : totalPersonLeft))
            }
          >
            পুরোটা ({money(scope === 'single' ? singleRemaining : totalPersonLeft)})
          </button>
        </div>

        {previewPlan.needsClarification ? (
          <div className="info" style={{ background: '#fff0ea', color: '#9c4308' }}>
            <b>{previewPlan.needsClarification.question}</b>
            <div className="grid" style={{ marginTop: '8px' }}>
              {previewPlan.needsClarification.options.map((opt) => (
                <button
                  key={opt.filter}
                  type="button"
                  className="btn l"
                  style={{ minHeight: '44px', padding: '8px', fontSize: '13.5px' }}
                  onClick={() => setTypeFilter(opt.filter)}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
        ) : (
          <div className="info">
            {amount > 0 ? (
              <>
                <b>হিসাবের প্রভাব:</b> {previewPlan.previewText}
                {previewPlan.excessAmount > 0 && (
                  <>
                    <br />
                    বাকির চেয়ে অতিরিক্ত {money(previewPlan.excessAmount)} প্রয়োগ হবে না।
                  </>
                )}
              </>
            ) : (
              <>পেমেন্ট দিলে প্রভাব: {previewPlan.previewText}</>
            )}
          </div>
        )}

        <button
          type="button"
          className="btn"
          disabled={busy || amount <= 0 || Boolean(previewPlan.needsClarification)}
          onClick={() => void handleSubmit()}
        >
          {busy ? 'সেভ হচ্ছে…' : '✔ সেভ করুন'}
        </button>
      </div>
    </div>
  );
};

export const EditDebtSheet: React.FC<{
  debt: Debt;
  onClose: () => void;
  onSave: (
    debtId: string,
    person: string,
    phone: string,
    photo: string,
    debtType: DebtType,
    cat?: string,
  ) => void;
}> = ({ debt, onClose, onSave }) => {
  const [person, setPerson] = useState(debt.person);
  const [phone, setPhone] = useState(debt.phone || '');
  const [photo, setPhoto] = useState(debt.photo || '');
  const [debtType, setDebtType] = useState<DebtType>(getEffectiveDebtType(debt));
  const [cat, setCat] = useState<string>(debt.cat || 'অন্যান্য');
  const [err, setErr] = useState('');

  const isLinkedSaleOrPurchase = Boolean(debt.saleId || debt.purchaseId);
  const allowedTypes = debt.kind === 'receive' ? RECEIVE_DEBT_TYPES : PAY_DEBT_TYPES;

  const handleSave = () => {
    const cleanPerson = person.trim();
    if (!cleanPerson) {
      setErr('নাম খালি রাখা যাবে না');
      return;
    }
    setErr('');
    onSave(debt.id, cleanPerson, phone, photo, debtType, debtType === 'expense_payable' ? cat : undefined);
  };

  return (
    <div className="ov open" role="dialog" aria-modal="true" aria-label="কাস্টমারের তথ্য">
      <div className="bk" onClick={onClose} />
      <div className="sh">
        <div className="sh-h">
          <b>বাকি হিসাবের তথ্য</b>
          <button type="button" aria-label="বন্ধ করুন" onClick={onClose}>
            ✕
          </button>
        </div>
        <label>
          নাম
          <VoiceInput
            voiceLabel="নাম"
            value={person}
            onValueChange={(val) => {
              setPerson(val);
              if (err) setErr('');
            }}
          />
        </label>
        <label>
          ধরন {isLinkedSaleOrPurchase ? '(পণ্য ক্রয়/বিক্রির সাথে যুক্ত)' : ''}
          <select
            value={debtType}
            disabled={isLinkedSaleOrPurchase}
            onChange={(e) => setDebtType(e.target.value as DebtType)}
          >
            {allowedTypes.map((dtKey) => (
              <option key={dtKey} value={dtKey}>
                {DEBT_TYPE_LABELS[dtKey]}
              </option>
            ))}
          </select>
        </label>
        {debtType === 'expense_payable' && (
          <label>
            খরচের খাত
            <select value={cat} onChange={(e) => setCat(e.target.value)}>
              {RUNNING_EXPENSE_CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </label>
        )}
        <label>
          মোবাইল নম্বর (ঐচ্ছিক)
          <VoiceInput
            voiceLabel="মোবাইল নম্বর"
            voiceMode="phone"
            inputMode="numeric"
            value={phone}
            onValueChange={setPhone}
          />
        </label>
        <label>
          ছবি (ঐচ্ছিক)
          <div style={{ display: 'flex', gap: '10px', alignItems: 'center' }}>
            {photo && <img className="avt" src={photo} alt="কাস্টমারের ছবি" />}
            <input
              type="file"
              accept="image/*"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) cropPhotoFile(f, setPhoto);
              }}
            />
          </div>
        </label>
        {err && (
          <div className="er" role="alert">
            {err}
          </div>
        )}
        <button type="button" className="btn" onClick={handleSave}>
          ✔ সেভ করুন
        </button>
      </div>
    </div>
  );
};

export const CalcSheet: React.FC<{
  onClose: () => void;
  onUseAmount: (type: 'income' | 'expense', amt: number) => void;
  onToast: (msg: string) => void;
}> = ({ onClose, onUseAmount, onToast }) => {
  const [ce, setCe] = useState('');
  const cv = evalCalcExpr(ce);

  const keys = ['C', '(', ')', '/', '7', '8', '9', '*', '4', '5', '6', '-', '1', '2', '3', '+', '0', '.', '⌫', '='];
  const labels: Record<string, string> = { '*': '×', '/': '÷', '-': '−' };

  const press = (k: string) => {
    if (k === 'C') setCe('');
    else if (k === '⌫') setCe((prev) => prev.slice(0, -1));
    else if (k === '=') {
      if (cv !== null) setCe(String(cv));
    } else setCe((prev) => prev + k);
  };

  const handleUse = (t: 'income' | 'expense') => {
    if (cv === null || cv <= 0) {
      onToast('আগে হিসাব করুন');
      return;
    }
    onUseAmount(t, cv);
  };

  return (
    <div className="ov open" role="dialog" aria-modal="true" aria-label="ক্যালকুলেটর">
      <div className="bk" onClick={onClose} />
      <div className="sh">
        <div className="sh-h">
          <b>ক্যালকুলেটর</b>
          <button type="button" aria-label="বন্ধ করুন" onClick={onClose}>
            ✕
          </button>
        </div>
        <div className="heard" style={{ textAlign: 'right' }}>
          <div style={{ fontSize: '26px', color: 'var(--t)' }}>
            {tb(ce.replace(/\*/g, '×').replace(/\//g, '÷').replace(/-/g, '−') || '0')}
          </div>
          <div style={{ fontSize: '20px', color: 'var(--g)', fontWeight: 700, minHeight: '28px' }}>
            {cv === null ? '' : '= ' + tb(cv.toLocaleString('en-US'))}
          </div>
        </div>
        <div className="ky">
          {keys.map((k) => (
            <button
              key={k}
              type="button"
              className={'/*-+='.includes(k) ? 'op' : ''}
              onClick={() => press(k)}
            >
              {labels[k] || tb(k)}
            </button>
          ))}
        </div>
        <div className="grid">
          <button type="button" className="btn l" onClick={() => handleUse('income')}>
            অন্যান্য আয়ে যোগ
          </button>
          <button type="button" className="btn r" onClick={() => handleUse('expense')}>
            খরচ হিসেবে যোগ
          </button>
        </div>
      </div>
    </div>
  );
};

interface SpeechRecognitionInstance {
  lang: string;
  interimResults: boolean;
  onstart: (() => void) | null;
  onresult: ((e: { results: ArrayLike<{ 0: { transcript: string }; isFinal: boolean }> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

export const VoiceSheet: React.FC<{
  onClose: () => void;
  onSubmitText: (text: string) => void;
  onOpenHelp?: () => void;
  quickSaveEnabled?: boolean;
  onToggleQuickSave?: () => void;
}> = ({ onClose, onSubmitText, onOpenHelp, quickSaveEnabled, onToggleQuickSave }) => {
  const [listening, setListening] = useState(false);
  const [heard, setHeard] = useState('');
  const [verr, setVerr] = useState('');
  const [typed, setTyped] = useState('');
  const [countdownMs, setCountdownMs] = useState<number | null>(null);
  const recRef = useRef<SpeechRecognitionInstance | null>(null);
  const submittedRef = useRef(false);

  const stopRec = () => {
    try {
      recRef.current?.stop();
    } catch {
      // ignore
    }
    setListening(false);
  };

  const cancelCountdown = () => {
    setCountdownMs(null);
  };

  const submitFinal = (textToSend: string) => {
    const clean = textToSend.trim();
    if (!clean || submittedRef.current) return;
    submittedRef.current = true;
    setCountdownMs(null);
    stopRec();
    onSubmitText(clean);
  };

  const startRec = () => {
    submittedRef.current = false;
    setCountdownMs(null);
    setVerr('');
    setHeard('');
    const w = window as unknown as {
      SpeechRecognition?: new () => SpeechRecognitionInstance;
      webkitSpeechRecognition?: new () => SpeechRecognitionInstance;
    };
    const SR = w.SpeechRecognition || w.webkitSpeechRecognition;
    if (!SR) {
      setVerr('এই ব্রাউজারে ভয়েস চলে না। Chrome ব্যবহার করুন বা নিচে লিখে দিন।');
      return;
    }
    try {
      const rec = new SR();
      recRef.current = rec;
      rec.lang = 'bn-BD';
      rec.interimResults = true;
      rec.onstart = () => setListening(true);
      rec.onresult = (e) => {
        const list = Array.from(e.results);
        const transcript = list.map((r) => r[0].transcript).join(' ').trim();
        setHeard(transcript);
        if (list[list.length - 1]?.isFinal && transcript) {
          stopRec();
          setTyped(transcript);
          setCountdownMs(2000);
        }
      };
      rec.onerror = (e) => {
        setListening(false);
        setVerr(
          e.error === 'not-allowed'
            ? 'মাইক্রোফোনের অনুমতি দিন (ব্রাউজার সেটিংস)'
            : e.error === 'network'
              ? 'ভয়েসের জন্য ইন্টারনেট লাগবে। লিখে দিন।'
              : 'শুনতে পারিনি, আবার ট্যাপ করুন',
        );
      };
      rec.onend = () => setListening(false);
      rec.start();
    } catch {
      setVerr('মাইক চালু করা যায়নি');
    }
  };

  useEffect(() => {
    startRec();
    return () => {
      try {
        recRef.current?.stop();
      } catch {
        // ignore
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (countdownMs === null) return;
    if (countdownMs <= 0) {
      submitFinal(typed);
      return;
    }
    const timer = window.setTimeout(() => {
      setCountdownMs((prev) => (prev === null ? null : Math.max(0, prev - 100)));
    }, 100);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [countdownMs]);

  const handleClose = () => {
    setCountdownMs(null);
    stopRec();
    onClose();
  };

  return (
    <div
      className="ov open"
      role="dialog"
      aria-modal="true"
      aria-label="ভয়েস সহকারী"
      data-testid="voice-sheet"
    >
      <div className="bk" onClick={handleClose} />
      <div className="sh">
        <div className="sh-h">
          <b>ভয়েস সহকারী</b>
          <div style={{ display: 'flex', gap: '4px', alignItems: 'center' }}>
            {onOpenHelp && (
              <button
                type="button"
                aria-label="ভয়েস উদাহরণ দেখুন"
                style={{
                  minWidth: '44px',
                  minHeight: '44px',
                  borderRadius: '12px',
                  background: '#e8f5ec',
                  color: 'var(--g)',
                  fontWeight: 700,
                }}
                onClick={() => {
                  cancelCountdown();
                  stopRec();
                  onOpenHelp();
                }}
              >
                ?
              </button>
            )}
            <button
              type="button"
              aria-label="বন্ধ করুন"
              style={{ minWidth: '44px', minHeight: '44px' }}
              onClick={handleClose}
            >
              ✕
            </button>
          </div>
        </div>

        {onToggleQuickSave && (
          <div className="rw" style={{ padding: '4px 0' }}>
            <small className="mu">সিঙ্গেল হিসাব সাথে সাথে সেভ (দ্রুত সেভ)</small>
            <button
              type="button"
              className={`chip ${quickSaveEnabled ? 'on' : ''}`}
              style={{ minHeight: '44px', padding: '0 12px' }}
              aria-pressed={Boolean(quickSaveEnabled)}
              onClick={onToggleQuickSave}
            >
              {quickSaveEnabled ? 'দ্রুত সেভ: চালু' : 'দ্রুত সেভ: বন্ধ'}
            </button>
          </div>
        )}

        {listening ? (
          <div>
            <div className="mic on">
              <Ico name="mic" size={42} />
            </div>
            <div className="live">● মাইক চালু আছে — এখন বলুন</div>
            <div className="wv">
              {Array.from({ length: 9 }).map((_, idx) => (
                <i key={idx} />
              ))}
            </div>
            <p className="tr">
              {heard || <span className="mu">যেমন: “৫ টা মটর ৫০০০ করে কিনেছি”</span>}
            </p>
            <button
              type="button"
              className="btn o"
              style={{ minHeight: '44px' }}
              onClick={() => {
                stopRec();
                if (heard.trim()) {
                  setTyped(heard.trim());
                }
              }}
            >
              থামুন
            </button>
          </div>
        ) : (
          <div>
            <button
              type="button"
              className="mic"
              aria-label="মাইক চালু করুন"
              onClick={startRec}
            >
              <Ico name="mic" size={42} />
            </button>
            <div className="live off">মাইক বন্ধ — চালু করতে মাইকে ট্যাপ করুন</div>
            {verr && (
              <p className="tr" style={{ color: 'var(--o)' }}>
                {verr}
              </p>
            )}
          </div>
        )}

        {countdownMs !== null && (
          <div
            className="info"
            style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}
            data-testid="voice-countdown-banner"
          >
            <div className="rw">
              <b>{tb(((countdownMs / 1000).toFixed(1)))} সেকেন্ডে পাঠানো হচ্ছে…</b>
              <small>এডিট করলে থেমে যাবে</small>
            </div>
            <div
              style={{
                height: '6px',
                borderRadius: '999px',
                background: '#cfe8d8',
                overflow: 'hidden',
              }}
            >
              <div
                style={{
                  width: `${Math.max(0, Math.min(100, (countdownMs / 2000) * 100))}%`,
                  height: '100%',
                  background: 'var(--g)',
                  transition: 'width 0.1s linear',
                }}
              />
            </div>
          </div>
        )}

        <label>
          কথা বা লেখা (প্রয়োজনে ঠিক করে নিন)
          <textarea
            rows={2}
            placeholder="যেমন: আজ ২০০ টাকা চা নাস্তা খরচ আর রহিমকে ৫০০ টাকা ধার দিয়েছি"
            value={typed}
            onFocus={cancelCountdown}
            onChange={(e) => {
              cancelCountdown();
              setTyped(e.target.value);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && typed.trim()) {
                e.preventDefault();
                submitFinal(typed);
              }
            }}
          />
        </label>

        <div className={countdownMs !== null ? 'grid' : ''}>
          {countdownMs !== null && (
            <button
              type="button"
              className="btn l"
              style={{ minHeight: '46px' }}
              onClick={cancelCountdown}
            >
              থামান / এডিট
            </button>
          )}
          <button
            type="button"
            className="btn"
            style={{ minHeight: '46px' }}
            disabled={!typed.trim()}
            onClick={() => submitFinal(typed)}
          >
            এখনই পাঠান
          </button>
        </div>
      </div>
    </div>
  );
};

export interface ConfirmSheetProps {
  title: string;
  message: string;
  confirmLabel: string;
  cancelLabel?: string;
  tone?: 'danger' | 'primary';
  requireWord?: string;
  requirePassword?: boolean;
  busy?: boolean;
  zIndex?: number;
  onConfirm: (extra?: { password?: string }) => void;
  onCancel: () => void;
}

export const ConfirmSheet: React.FC<ConfirmSheetProps> = ({
  title,
  message,
  confirmLabel,
  cancelLabel = 'বাতিল',
  tone = 'danger',
  requireWord,
  requirePassword,
  busy = false,
  zIndex,
  onConfirm,
  onCancel,
}) => {
  const [typedWord, setTypedWord] = useState('');
  const [password, setPassword] = useState('');

  const wordOk = !requireWord || typedWord.trim() === requireWord;
  const pwOk = !requirePassword || password.length > 0;
  const canConfirm = !busy && wordOk && pwOk;

  return (
    <div
      className="ov open"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      style={zIndex ? { zIndex } : undefined}
    >
      <div className="bk" onClick={() => !busy && onCancel()} />
      <div className="sh">
        <div className="sh-h">
          <b className={tone === 'danger' ? 'ro' : 'gr'}>{title}</b>
          <button
            type="button"
            aria-label="বন্ধ করুন"
            disabled={busy}
            onClick={onCancel}
          >
            ✕
          </button>
        </div>

        <p style={{ fontSize: '15px', lineHeight: 1.5 }}>{message}</p>

        {requireWord && (
          <label>
            নিশ্চিত করতে লিখুন “{requireWord}”
            <VoiceInput
              voiceLabel="নিশ্চিতকরণ শব্দ"
              value={typedWord}
              placeholder={requireWord}
              autoComplete="off"
              onValueChange={setTypedWord}
            />
          </label>
        )}

        {requirePassword && (
          <label>
            নিশ্চিত করতে বর্তমান পাসওয়ার্ড দিন
            <VoiceInput
              voiceLabel="বর্তমান পাসওয়ার্ড"
              voiceMode="text"
              type="password"
              value={password}
              placeholder="পাসওয়ার্ড"
              onValueChange={setPassword}
            />
          </label>
        )}

        <div className="grid">
          <button
            type="button"
            className="btn l"
            disabled={busy}
            onClick={onCancel}
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            className={tone === 'danger' ? 'btn o' : 'btn'}
            disabled={!canConfirm}
            onClick={() => onConfirm({ password })}
          >
            {busy ? 'অপেক্ষা করুন…' : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
};
