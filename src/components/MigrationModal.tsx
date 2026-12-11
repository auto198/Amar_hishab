import React, { useMemo, useState } from 'react';
import type { AppData, DebtType } from '../types';
import {
  analyzeLegacyMigration,
  DEBT_TYPE_LABELS,
  PAY_DEBT_TYPES,
  RECEIVE_DEBT_TYPES,
} from '../utils/accounting';
import { day, money, tb } from '../utils/bengali';

interface MigrationModalProps {
  db: AppData;
  onClose: () => void;
  onApplyMigration: (debtTypeOverrides: Record<string, DebtType>) => Promise<void>;
}

export const MigrationModal: React.FC<MigrationModalProps> = ({
  db,
  onClose,
  onApplyMigration,
}) => {
  const plan = useMemo(() => analyzeLegacyMigration(db), [db]);

  const [debtTypes, setDebtTypes] = useState<Record<string, DebtType>>(() => {
    const init: Record<string, DebtType> = {};
    for (const item of plan.untypedDebts) {
      init[item.debt.id] = item.defaultType;
    }
    return init;
  });
  const [busy, setBusy] = useState(false);

  const handleBulkLoans = () => {
    const next: Record<string, DebtType> = {};
    for (const item of plan.untypedDebts) {
      next[item.debt.id] = item.debt.kind === 'pay' ? 'loan_taken' : 'loan_given';
    }
    setDebtTypes(next);
  };

  const handleBulkBusiness = () => {
    const next: Record<string, DebtType> = {};
    for (const item of plan.untypedDebts) {
      next[item.debt.id] = item.debt.kind === 'pay' ? 'purchase_payable' : 'sale_receivable';
    }
    setDebtTypes(next);
  };

  const handleConfirm = async () => {
    setBusy(true);
    try {
      // Automatic safety JSON backup before migration
      try {
        const blob = new Blob(
          [JSON.stringify({ app: 'amar-hisab-pre-migration', date: day(), db }, null, 2)],
          { type: 'application/json' },
        );
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `amar-hisab-pre-migration-backup-${day()}.json`;
        a.click();
        window.setTimeout(() => URL.revokeObjectURL(url), 5000);
      } catch {
        // Ignore download restriction if headless/blocked
      }
      await onApplyMigration(debtTypes);
      onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="ov open"
      role="dialog"
      aria-modal="true"
      aria-label="পুরনো হিসাব নতুন নিয়মে রূপান্তর"
      style={{ zIndex: 25 }}
    >
      <div className="bk" onClick={() => !busy && onClose()} />
      <div className="sh">
        <div className="sh-h">
          <b>পুরনো হিসাব রূপান্তর (একবার)</b>
          <button type="button" aria-label="বন্ধ করুন" onClick={onClose} disabled={busy}>
            ✕
          </button>
        </div>

        <div className="info">
          নতুন নিয়মে পণ্য ক্রয় খরচ হিসেবে নয় বরং স্টক হিসেবে আলাদা থাকবে এবং বিক্রিতে লাভ-ক্ষতি হিসাব হবে। আপডেট শুরুর আগে স্বয়ংক্রিয়ভাবে একটি JSON ব্যাকআপ ডাউনলোড হবে।
        </div>

        {/* Section 1: Purchases */}
        <div className="st">
          <div className="rw">
            <b>১. পণ্য ক্রয় (খরচ থেকে ক্রয় তালিকায়)</b>
            <span className="bg">{tb(plan.buyTxsToConvert.length)}টি</span>
          </div>
          {plan.buyTxsToConvert.length > 0 ? (
            <div style={{ marginTop: '6px', display: 'flex', flexDirection: 'column', gap: '4px' }}>
              {plan.buyTxsToConvert.slice(0, 4).map((b) => (
                <small key={b.tx.id} className="mu">
                  • {tb(b.tx.date)} — {b.productName} ({tb(b.qty)} পিস) · {money(b.totalCost)}
                </small>
              ))}
              {plan.buyTxsToConvert.length > 4 && (
                <small className="mu">… আরও {tb(plan.buyTxsToConvert.length - 4)}টি</small>
              )}
            </div>
          ) : (
            <small className="mu">কোনো পুরনো ক্রয় খরচ নেই</small>
          )}
        </div>

        {/* Section 2: Sales */}
        <div className="st">
          <div className="rw">
            <b>২. পণ্য বিক্রি (COGS ও লাভ সহ)</b>
            <span className="bg">{tb(plan.saleTxsToConvert.length)}টি</span>
          </div>
          {plan.saleTxsToConvert.length > 0 ? (
            <div style={{ marginTop: '6px', display: 'flex', flexDirection: 'column', gap: '4px' }}>
              {plan.saleTxsToConvert.slice(0, 4).map((s) => (
                <small key={s.tx.id} className={s.costUnknown ? 'ro' : 'mu'}>
                  • {tb(s.tx.date)} — {s.productName} ({tb(s.qty)} পিস) · {money(s.total)} ·{' '}
                  {s.costUnknown ? '⚠ কেনা দাম অজানা' : `খরচ ${money(s.totalCogs)}`}
                </small>
              ))}
              {plan.saleTxsToConvert.length > 4 && (
                <small className="mu">… আরও {tb(plan.saleTxsToConvert.length - 4)}টি</small>
              )}
            </div>
          ) : (
            <small className="mu">কোনো পুরনো পণ্য বিক্রি নেই</small>
          )}
        </div>

        {/* Section 3: Untyped Debts */}
        <div className="st">
          <div className="rw">
            <b>৩. বাকি হিসাবের ধরন নির্ধারণ</b>
            <span className="bg lw">{tb(plan.untypedDebts.length)}টি</span>
          </div>
          <small className="mu" style={{ marginTop: '4px' }}>
            নিরাপত্তার জন্য সব ধরনহীন বাকি ডিফল্টভাবে “ধার” রাখা হয়েছে যাতে পুরনো আয়-খরচ হঠাৎ না বদলায়। প্রয়োজনে পাল্টে নিন:
          </small>

          {plan.untypedDebts.length > 0 && (
            <>
              <div className="grid" style={{ marginTop: '8px' }}>
                <button
                  type="button"
                  className="btn l"
                  style={{ minHeight: '44px', padding: '8px', fontSize: '13px' }}
                  onClick={handleBulkLoans}
                >
                  সব “ধার” রাখুন
                </button>
                <button
                  type="button"
                  className="btn l"
                  style={{ minHeight: '44px', padding: '8px', fontSize: '13px' }}
                  onClick={handleBulkBusiness}
                >
                  সব “বাকি বিক্রি/ক্রয়” দিন
                </button>
              </div>

              <div
                style={{
                  marginTop: '8px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '8px',
                  maxHeight: '220px',
                  overflow: 'auto',
                }}
              >
                {plan.untypedDebts.map(({ debt, defaultType }) => {
                  const options =
                    debt.kind === 'receive' ? RECEIVE_DEBT_TYPES : PAY_DEBT_TYPES;
                  const val = debtTypes[debt.id] || defaultType;
                  return (
                    <div
                      key={debt.id}
                      style={{
                        border: '1px solid var(--ln)',
                        borderRadius: '12px',
                        padding: '8px',
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: '8px',
                      }}
                    >
                      <div style={{ minWidth: 0 }}>
                        <b style={{ fontSize: '14px', display: 'block' }}>{debt.person}</b>
                        <small className="mu">
                          {debt.kind === 'receive' ? 'পাওনা' : 'দেনা'} · {money(debt.amt)} ·{' '}
                          {tb(debt.date)}
                        </small>
                      </div>
                      <select
                        aria-label={`${debt.person}-এর ধরন`}
                        value={val}
                        onChange={(e) =>
                          setDebtTypes((prev) => ({
                            ...prev,
                            [debt.id]: e.target.value as DebtType,
                          }))
                        }
                        style={{ width: 'auto', minWidth: '138px', padding: '8px', fontSize: '13.5px' }}
                      >
                        {options.map((t) => (
                          <option key={t} value={t}>
                            {DEBT_TYPE_LABELS[t]}
                          </option>
                        ))}
                      </select>
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </div>

        <div className="grid">
          <button type="button" className="btn l" onClick={onClose} disabled={busy}>
            পরে করব
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => void handleConfirm()}
            disabled={busy || !plan.needsMigration}
          >
            {busy ? 'আপডেট হচ্ছে…' : 'ব্যাকআপ নিয়ে আপডেট করুন'}
          </button>
        </div>
      </div>
    </div>
  );
};
