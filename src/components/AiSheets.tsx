import React, { useEffect, useMemo, useState } from 'react';
import type {
  AppData,
  ExpenseCategory,
  FormDraft,
  MemoryRuleSource,
  SpendBucket,
} from '../types';
import {
  AI_HELP_EXAMPLES,
  type AiAction,
  type AiActionLogEntry,
  convertActionBucket,
  describeAiAction,
  toFormDraft,
} from '../utils/aiTools';
import { BUCKET_META } from '../utils/bucketClassifier';
import { round2 } from '../utils/accounting';
import { bn, tb } from '../utils/bengali';

const SPEND_BUCKETS: SpendBucket[] = ['product', 'shop_expense', 'personal_expense'];

interface InlineEditDraft {
  label: string;
  qty: string;
  unitPriceOrCost: string;
  sellingPrice: string;
  amount: string;
  party: string;
}

function buildInlineEditDraft(act: AiAction): InlineEditDraft | null {
  switch (act.type) {
    case 'add_purchase':
      return {
        label: act.productName,
        qty: String(act.qty),
        unitPriceOrCost: String(
          act.unitCost ?? (act.qty > 0 && act.totalCost ? round2(act.totalCost / act.qty) : 0),
        ),
        sellingPrice: act.sellingPrice ? String(act.sellingPrice) : '',
        amount: '',
        party: act.supplier || '',
      };
    case 'add_sale':
      return {
        label: act.productName,
        qty: String(act.qty),
        unitPriceOrCost: String(
          act.unitPrice ?? (act.qty > 0 && act.total ? round2(act.total / act.qty) : 0),
        ),
        sellingPrice: '',
        amount: act.total ? String(act.total) : '',
        party: act.customer || '',
      };
    case 'upsert_product':
      return {
        label: act.productName,
        qty: String(act.qty ?? 0),
        unitPriceOrCost: act.cost && act.cost > 0 ? String(act.cost) : '',
        sellingPrice: act.price ? String(act.price) : '',
        amount: '',
        party: '',
      };
    case 'add_expense':
    case 'add_other_income':
      return {
        label: act.note,
        qty: '',
        unitPriceOrCost: '',
        sellingPrice: '',
        amount: String(act.amount),
        party: '',
      };
    default:
      return null;
  }
}

export const AiPreviewSheet: React.FC<{
  rawText: string;
  normalizedText?: string;
  initialActions: AiAction[];
  db: AppData;
  onClose: () => void;
  onConfirmActions: (actions: AiAction[], rawText: string) => Promise<void>;
  onEditSingleDraft: (draft: FormDraft) => void;
  onSaveItemRule?: (params: {
    normalizedItem: string;
    displayName: string;
    bucket: SpendBucket;
    category?: ExpenseCategory;
    source?: MemoryRuleSource;
  }) => Promise<void>;
}> = ({
  rawText,
  normalizedText,
  initialActions,
  db,
  onClose,
  onConfirmActions,
  onEditSingleDraft,
  onSaveItemRule,
}) => {
  const [actions, setActions] = useState<AiAction[]>(initialActions);
  const [selected, setSelected] = useState<boolean[]>(() => initialActions.map(() => true));
  const [editingIdx, setEditingIdx] = useState<number | null>(null);
  const [editDraft, setEditDraft] = useState<InlineEditDraft | null>(null);
  const [rememberPrompt, setRememberPrompt] = useState<
    Record<
      number,
      {
        itemKey: string;
        itemName: string;
        bucket: SpendBucket;
        category?: ExpenseCategory;
        saved?: boolean;
      }
    >
  >({});
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setActions(initialActions);
    setSelected(initialActions.map(() => true));
    setRememberPrompt({});
    setEditingIdx(null);
    setEditDraft(null);
  }, [initialActions]);

  const describedList = useMemo(
    () => actions.map((act) => describeAiAction(act, db)),
    [actions, db],
  );

  const checkedItems = useMemo(
    () =>
      actions
        .map((act, idx) => ({ act, desc: describedList[idx], idx }))
        .filter((item) => selected[item.idx]),
    [actions, describedList, selected],
  );

  const hasPendingClarification = checkedItems.some(
    (item) => Boolean(item.desc.clarification) || item.act.type === 'ask_clarification',
  );

  const singleEditableDraft = useMemo(() => {
    if (checkedItems.length !== 1) return null;
    const only = checkedItems[0];
    if (!only.desc.editable) return null;
    return toFormDraft(only.act, db);
  }, [checkedItems, db]);

  const handleSave = async () => {
    if (checkedItems.length === 0 || hasPendingClarification) return;
    setBusy(true);
    try {
      await onConfirmActions(
        checkedItems.map((i) => i.act),
        rawText,
      );
    } finally {
      setBusy(false);
    }
  };

  const handleSwitchBucket = (idx: number, targetBucket: SpendBucket) => {
    const current = actions[idx];
    const desc = describedList[idx];
    if (!current || !desc?.bucketInfo) return;
    if (desc.bucketInfo.bucket === targetBucket) return;

    const converted = convertActionBucket(current, targetBucket, db);
    const markedConverted: AiAction =
      converted.type === 'add_expense' || converted.type === 'add_purchase'
        ? { ...converted, wasCorrected: true, skipAutoRuleLearn: false }
        : converted;
    const nextDesc = describeAiAction(markedConverted, db);
    setActions((prev) => prev.map((item, i) => (i === idx ? markedConverted : item)));

    if (onSaveItemRule && desc.bucketInfo.itemKey) {
      setRememberPrompt((prev) => ({
        ...prev,
        [idx]: {
          itemKey: desc.bucketInfo!.itemKey,
          itemName: desc.bucketInfo!.itemName,
          bucket: targetBucket,
          category: nextDesc.bucketInfo?.category,
          saved: false,
        },
      }));
    }
  };

  const applyInlineEdit = (idx: number) => {
    const act = actions[idx];
    if (!act || !editDraft) {
      setEditingIdx(null);
      setEditDraft(null);
      return;
    }

    const cleanLabel = editDraft.label.trim();
    const parseNum = (s: string): number => {
      const v = Number(bn(s).replace(/[^0-9.]/g, ''));
      return Number.isFinite(v) ? v : 0;
    };

    let updated: AiAction = act;
    if (act.type === 'add_purchase') {
      const qtyVal = Math.max(0.01, parseNum(editDraft.qty) || act.qty);
      const unitVal = Math.max(0, parseNum(editDraft.unitPriceOrCost));
      const sellVal = parseNum(editDraft.sellingPrice);
      const nextTotal = round2(unitVal * qtyVal);
      updated = {
        ...act,
        productName: cleanLabel || act.productName,
        qty: qtyVal,
        unitCost: unitVal,
        totalCost: nextTotal,
        paidNow:
          act.paidNow !== undefined && act.paidNow < (act.totalCost ?? nextTotal)
            ? Math.min(nextTotal, act.paidNow)
            : nextTotal,
        sellingPrice: sellVal > 0 ? sellVal : undefined,
        supplier: editDraft.party.trim() || undefined,
        matchedItemName: cleanLabel || act.productName,
        wasCorrected: true,
      };
    } else if (act.type === 'add_sale') {
      const qtyVal = Math.max(0.01, parseNum(editDraft.qty) || act.qty);
      const unitVal = Math.max(0, parseNum(editDraft.unitPriceOrCost));
      const nextTotal = unitVal > 0 ? round2(unitVal * qtyVal) : Math.max(0, parseNum(editDraft.amount));
      updated = {
        ...act,
        productName: cleanLabel || act.productName,
        qty: qtyVal,
        unitPrice: unitVal > 0 ? unitVal : qtyVal > 0 ? round2(nextTotal / qtyVal) : undefined,
        total: nextTotal > 0 ? nextTotal : undefined,
        paidNow:
          act.paidNow !== undefined && act.total !== undefined && act.paidNow < act.total
            ? Math.min(nextTotal, act.paidNow)
            : nextTotal,
        customer: editDraft.party.trim() || undefined,
        wasCorrected: true,
      };
    } else if (act.type === 'upsert_product') {
      const qtyVal = Math.max(0, parseNum(editDraft.qty));
      const costVal = Math.max(0, parseNum(editDraft.unitPriceOrCost));
      const sellVal = Math.max(0, parseNum(editDraft.sellingPrice));
      updated = {
        ...act,
        productName: cleanLabel || act.productName,
        qty: qtyVal,
        cost: costVal,
        costUnknown: costVal <= 0,
        price: sellVal,
        wasCorrected: true,
      };
    } else if (act.type === 'add_expense' || act.type === 'add_other_income') {
      const amtVal = Math.max(1, parseNum(editDraft.amount) || act.amount);
      updated = {
        ...act,
        note: cleanLabel || act.note,
        amount: amtVal,
        wasCorrected: true,
      };
    }

    setActions((prev) => prev.map((item, i) => (i === idx ? updated : item)));
    setEditingIdx(null);
    setEditDraft(null);
  };

  const showNormalized =
    normalizedText && normalizedText.trim() && normalizedText.trim() !== rawText.trim();

  return (
    <div
      className="ov open"
      role="dialog"
      aria-modal="true"
      aria-label="হিসাব যাচাই ও সেভ"
      data-testid="ai-preview-sheet"
    >
      <div className="bk" onClick={() => !busy && onClose()} />
      <div className="sh">
        <div className="sh-h">
          <b>
            {actions.length > 1
              ? `${tb(actions.length)}টি হিসাব পাওয়া গেছে`
              : 'হিসাব দেখে নিন'}
          </b>
          <button
            type="button"
            aria-label="বন্ধ করুন"
            disabled={busy}
            style={{ minWidth: '44px', minHeight: '44px' }}
            onClick={onClose}
          >
            ✕
          </button>
        </div>

        <div className="heard">
          <div>🎙️ “{rawText}”</div>
          {showNormalized && (
            <small className="mu" style={{ display: 'block', marginTop: '4px' }}>
              স্বয়ংক্রিয় ঠিক করা হয়েছে: {normalizedText}
            </small>
          )}
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
          {describedList.map((desc, idx) => {
            const act = actions[idx];
            const isChecked = Boolean(selected[idx]);
            const bi = desc.bucketInfo;
            const rp = rememberPrompt[idx];
            const canInlineEdit = editingIdx !== idx && buildInlineEditDraft(act) !== null;
            const isNoisyRecovery = act.type === 'add_purchase' && Boolean(act.noisyBuyRecovered);
            const badgeStyle: React.CSSProperties | undefined = bi
              ? {
                  background: bi.bg,
                  color: bi.color,
                  border: `1.5px solid ${bi.border}`,
                }
              : desc.tone === 'orange'
                ? { background: '#fff0ea', color: '#9c4308' }
                : desc.tone === 'neutral'
                  ? { background: '#eef2ef', color: 'var(--t)' }
                  : undefined;

            return (
              <div
                key={idx}
                className="card"
                style={{
                  padding: '12px 14px',
                  opacity: isChecked ? 1 : 0.55,
                  borderColor: desc.warningText || isNoisyRecovery ? '#f6b394' : undefined,
                }}
              >
                <div className="rw" style={{ alignItems: 'flex-start', gap: '10px' }}>
                  {actions.length > 1 && (
                    <input
                      type="checkbox"
                      checked={isChecked}
                      aria-label={`অ্যাকশন ${tb(idx + 1)} নির্বাচন করুন`}
                      style={{ width: '22px', height: '22px', marginTop: '2px', flexShrink: 0 }}
                      onChange={(e) =>
                        setSelected((prev) =>
                          prev.map((v, i) => (i === idx ? e.target.checked : v)),
                        )
                      }
                    />
                  )}
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div className="rw" style={{ gap: '8px', alignItems: 'center' }}>
                      <b style={{ fontSize: '15.5px' }}>{desc.title}</b>
                      <span
                        className="bg"
                        data-testid={`preview-bucket-badge-${idx}`}
                        style={badgeStyle}
                      >
                        {desc.badge}
                      </span>
                    </div>
                    <small className="mu" style={{ display: 'block', marginTop: '2px' }}>
                      {desc.subtitle}
                    </small>
                    {(desc.reasonLine || desc.priceHint) && (
                      <div
                        style={{
                          display: 'flex',
                          flexDirection: 'column',
                          gap: '3px',
                          marginTop: '6px',
                        }}
                      >
                        {desc.reasonLine && (
                          <small
                            data-testid={`preview-reason-${idx}`}
                            style={{
                              display: 'inline-block',
                              fontSize: '12px',
                              fontWeight: 600,
                              color: '#0A5E2F',
                              background: '#eef8f1',
                              border: '1px solid #cce7d5',
                              borderRadius: '8px',
                              padding: '3px 8px',
                            }}
                          >
                            🧠 {desc.reasonLine}
                          </small>
                        )}
                        {desc.priceHint && (
                          <small
                            data-testid={`preview-price-hint-${idx}`}
                            style={{
                              display: 'inline-block',
                              fontSize: '12px',
                              fontWeight: 600,
                              color: '#1d4ed8',
                              background: '#eff6ff',
                              border: '1px solid #bfdbfe',
                              borderRadius: '8px',
                              padding: '3px 8px',
                            }}
                          >
                            💡 {desc.priceHint}
                          </small>
                        )}
                      </div>
                    )}
                  </div>
                </div>

                {isNoisyRecovery && (
                  <small
                    style={{
                      display: 'block',
                      marginTop: '6px',
                      color: '#9c4308',
                      fontWeight: 600,
                      fontSize: '12px',
                    }}
                  >
                    🎙️ ভয়েস শব্দ থেকে ক্রয় অনুমান করা হয়েছে — পণ্যের নাম ও দাম যাচাই করে সেভ করুন
                  </small>
                )}

                <div
                  className="info"
                  style={{
                    fontSize: '13px',
                    padding: '8px 10px',
                    background: desc.warningText ? '#fff0ea' : undefined,
                    color: desc.warningText ? '#9c4308' : undefined,
                  }}
                >
                  <div>{desc.impactText}</div>
                  {desc.warningText && (
                    <div style={{ fontWeight: 700, marginTop: '3px' }}>⚠ {desc.warningText}</div>
                  )}
                </div>

                {canInlineEdit && (
                  <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                    <button
                      type="button"
                      className="chip"
                      data-testid={`preview-inline-edit-btn-${idx}`}
                      style={{ minHeight: '44px', fontSize: '12.5px', padding: '4px 12px' }}
                      disabled={busy}
                      onClick={() => {
                        setEditingIdx(idx);
                        setEditDraft(buildInlineEditDraft(act));
                      }}
                    >
                      ✏️ নাম/দাম ঠিক করুন
                    </button>
                  </div>
                )}

                {editingIdx === idx && editDraft && (
                  <div
                    data-testid={`preview-inline-editor-${idx}`}
                    style={{
                      background: '#f8faf8',
                      border: '1px solid var(--ln)',
                      borderRadius: '12px',
                      padding: '10px',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '8px',
                    }}
                  >
                    <label style={{ fontSize: '12.5px' }}>
                      {act.type === 'add_expense' || act.type === 'add_other_income'
                        ? 'বিবরণ'
                        : 'পণ্যের নাম'}
                      <input
                        value={editDraft.label}
                        onChange={(e) =>
                          setEditDraft((prev) => (prev ? { ...prev, label: e.target.value } : null))
                        }
                      />
                    </label>
                    {(act.type === 'add_purchase' ||
                      act.type === 'add_sale' ||
                      act.type === 'upsert_product') && (
                      <div className="grid">
                        <label style={{ fontSize: '12.5px' }}>
                          পরিমাণ
                          <input
                            inputMode="decimal"
                            value={editDraft.qty}
                            onChange={(e) =>
                              setEditDraft((prev) => (prev ? { ...prev, qty: e.target.value } : null))
                            }
                          />
                        </label>
                        <label style={{ fontSize: '12.5px' }}>
                          {act.type === 'add_sale' ? 'পিস বিক্রি (৳)' : 'পিস কেনা (৳)'}
                          <input
                            inputMode="decimal"
                            value={editDraft.unitPriceOrCost}
                            onChange={(e) =>
                              setEditDraft((prev) =>
                                prev ? { ...prev, unitPriceOrCost: e.target.value } : null,
                              )
                            }
                          />
                        </label>
                      </div>
                    )}
                    {(act.type === 'add_purchase' || act.type === 'upsert_product') && (
                      <label style={{ fontSize: '12.5px' }}>
                        বিক্রয়মূল্য (ঐচ্ছিক ৳)
                        <input
                          inputMode="decimal"
                          value={editDraft.sellingPrice}
                          onChange={(e) =>
                            setEditDraft((prev) =>
                              prev ? { ...prev, sellingPrice: e.target.value } : null,
                            )
                          }
                        />
                      </label>
                    )}
                    {(act.type === 'add_expense' || act.type === 'add_other_income') && (
                      <label style={{ fontSize: '12.5px' }}>
                        টাকা (৳)
                        <input
                          inputMode="decimal"
                          value={editDraft.amount}
                          onChange={(e) =>
                            setEditDraft((prev) =>
                              prev ? { ...prev, amount: e.target.value } : null,
                            )
                          }
                        />
                      </label>
                    )}
                    {(act.type === 'add_purchase' || act.type === 'add_sale') && (
                      <label style={{ fontSize: '12.5px' }}>
                        {act.type === 'add_purchase' ? 'সাপ্লায়ার (ঐচ্ছিক)' : 'কাস্টমার (ঐচ্ছিক)'}
                        <input
                          value={editDraft.party}
                          onChange={(e) =>
                            setEditDraft((prev) => (prev ? { ...prev, party: e.target.value } : null))
                          }
                        />
                      </label>
                    )}
                    <div className="grid">
                      <button
                        type="button"
                        className="btn l"
                        style={{ minHeight: '44px' }}
                        onClick={() => {
                          setEditingIdx(null);
                          setEditDraft(null);
                        }}
                      >
                        বাতিল
                      </button>
                      <button
                        type="button"
                        className="btn"
                        style={{ minHeight: '44px' }}
                        onClick={() => applyInlineEdit(idx)}
                      >
                        ✔ প্রয়োগ করুন
                      </button>
                    </div>
                  </div>
                )}

                {bi?.switchable && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                    <small className="mu" style={{ fontSize: '12px' }}>
                      খাত বদলাতে এক ট্যাপ করুন:
                    </small>
                    <div className="chips" style={{ marginTop: 0 }}>
                      {SPEND_BUCKETS.map((bKey) => {
                        const meta = BUCKET_META[bKey];
                        const isActive = bi.bucket === bKey;
                        return (
                          <button
                            key={bKey}
                            type="button"
                            className={`chip ${isActive ? 'on' : ''}`}
                            data-testid={`bucket-switch-${idx}-${bKey}`}
                            disabled={busy}
                            style={{
                              minHeight: '44px',
                              fontSize: '12.5px',
                              padding: '6px 11px',
                              ...(isActive
                                ? {
                                    background: meta.color,
                                    borderColor: meta.color,
                                    color: '#fff',
                                  }
                                : {
                                    background: meta.bg,
                                    borderColor: meta.border,
                                    color: meta.color,
                                  }),
                            }}
                            onClick={() => handleSwitchBucket(idx, bKey)}
                          >
                            {isActive ? `✓ ${meta.label}` : meta.label}
                          </button>
                        );
                      })}
                    </div>

                    {rp && !rp.saved && onSaveItemRule && (
                      <div
                        data-testid={`remember-rule-prompt-${idx}`}
                        style={{
                          background: '#f6faf7',
                          border: '1px solid #cce7d5',
                          borderRadius: '12px',
                          padding: '8px 10px',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: '8px',
                          flexWrap: 'wrap',
                        }}
                      >
                        <small style={{ fontWeight: 700, color: '#0A5E2F' }}>
                          “{rp.itemName}” — পরের বার থেকেও এভাবে?
                        </small>
                        <div style={{ display: 'flex', gap: '6px' }}>
                          <button
                            type="button"
                            className="chip on"
                            style={{ minHeight: '44px', fontSize: '12.5px' }}
                            onClick={() => {
                              void onSaveItemRule({
                                normalizedItem: rp.itemKey,
                                displayName: rp.itemName,
                                bucket: rp.bucket,
                                category: rp.category,
                                source: 'user_corrected',
                              });
                              setActions((prev) =>
                                prev.map((item, i) =>
                                  i === idx &&
                                  (item.type === 'add_expense' || item.type === 'add_purchase')
                                    ? { ...item, wasCorrected: true, skipAutoRuleLearn: false }
                                    : item,
                                ),
                              );
                              setRememberPrompt((prev) => ({
                                ...prev,
                                [idx]: { ...rp, saved: true },
                              }));
                            }}
                          >
                            হ্যাঁ, মনে রাখো
                          </button>
                          <button
                            type="button"
                            className="chip"
                            style={{ minHeight: '44px', fontSize: '12.5px' }}
                            onClick={() => {
                              setActions((prev) =>
                                prev.map((item, i) =>
                                  i === idx &&
                                  (item.type === 'add_expense' || item.type === 'add_purchase')
                                    ? { ...item, skipAutoRuleLearn: true }
                                    : item,
                                ),
                              );
                              setRememberPrompt((prev) => {
                                const copy = { ...prev };
                                delete copy[idx];
                                return copy;
                              });
                            }}
                          >
                            শুধু এবার
                          </button>
                        </div>
                      </div>
                    )}
                    {rp?.saved && (
                      <small style={{ color: '#0A5E2F', fontWeight: 700 }}>
                        ✓ নিয়ম মনে রাখা হয়েছে (“{rp.itemName}”)
                      </small>
                    )}
                  </div>
                )}

                {desc.clarification && (
                  <div
                    style={{
                      background: '#fff7ed',
                      border: '1px solid #fed7aa',
                      borderRadius: '14px',
                      padding: '10px',
                    }}
                  >
                    <b style={{ fontSize: '13.5px', color: '#9c4308', display: 'block' }}>
                      {desc.clarification.question}
                    </b>
                    <div className="chips" style={{ marginTop: '8px' }}>
                      {desc.clarification.options.map((opt, optIdx) => (
                        <button
                          key={optIdx}
                          type="button"
                          className="btn l"
                          style={{
                            minHeight: '44px',
                            padding: '8px 12px',
                            fontSize: '13.5px',
                            width: 'auto',
                          }}
                          onClick={() =>
                            setActions((prev) =>
                              prev.map((item, i) => (i === idx ? opt.updatedAction : item)),
                            )
                          }
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>

        <div className={singleEditableDraft ? 'grid' : ''}>
          {singleEditableDraft && (
            <button
              type="button"
              className="btn l"
              style={{ minHeight: '46px' }}
              disabled={busy}
              onClick={() => onEditSingleDraft(singleEditableDraft)}
            >
              ফর্মে এডিট করুন
            </button>
          )}
          <button
            type="button"
            className="btn"
            style={{ minHeight: '46px' }}
            disabled={busy || checkedItems.length === 0 || hasPendingClarification}
            onClick={() => void handleSave()}
          >
            {busy
              ? 'সেভ হচ্ছে…'
              : checkedItems.length > 1
                ? `✔ ${tb(checkedItems.length)}টি একসাথে সেভ করুন`
                : '✔ সেভ করুন'}
          </button>
        </div>
      </div>
    </div>
  );
};

export const AiHelpSheet: React.FC<{
  onClose: () => void;
  onSelectExample: (command: string) => void;
}> = ({ onClose, onSelectExample }) => {
  return (
    <div
      className="ov open"
      role="dialog"
      aria-modal="true"
      aria-label="ভয়েস ও চ্যাট নির্দেশিকা"
      data-testid="ai-help-sheet"
    >
      <div className="bk" onClick={onClose} />
      <div className="sh">
        <div className="sh-h">
          <b>ভয়েস ও চ্যাট উদাহরণ (১২টি)</b>
          <button
            type="button"
            aria-label="বন্ধ করুন"
            style={{ minWidth: '44px', minHeight: '44px' }}
            onClick={onClose}
          >
            ✕
          </button>
        </div>

        <div className="info">
          যেকোনো উদাহরণে ট্যাপ করলে সাথে সাথে চালিয়ে দেখতে পারবেন। তারিখ, ঘড়ি, গণনা ও রিপোর্টের প্রশ্ন সম্পূর্ণ ফ্রি — AI খরচ হয় না।
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
          {AI_HELP_EXAMPLES.map((ex, idx) => (
            <button
              key={idx}
              type="button"
              className="card"
              style={{ textAlign: 'left', padding: '12px 14px', minHeight: '48px' }}
              onClick={() => {
                onClose();
                onSelectExample(ex.command);
              }}
            >
              <div className="rw">
                <span className="bg">{ex.category}</span>
                <small className="gr" style={{ fontWeight: 700 }}>
                  চালান →
                </small>
              </div>
              <b style={{ fontSize: '15px' }}>“{ex.command}”</b>
              <small className="mu">{ex.hint}</small>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
};

export const AiLogSheet: React.FC<{
  entries: AiActionLogEntry[];
  onClose: () => void;
  onClear: () => void;
  onReplay: (text: string) => void;
}> = ({ entries, onClose, onClear, onReplay }) => {
  return (
    <div
      className="ov open"
      role="dialog"
      aria-modal="true"
      aria-label="AI অ্যাকশন লগ"
      data-testid="ai-log-sheet"
    >
      <div className="bk" onClick={onClose} />
      <div className="sh">
        <div className="sh-h">
          <b>AI অ্যাকশন লগ ({tb(entries.length)})</b>
          <button
            type="button"
            aria-label="বন্ধ করুন"
            style={{ minWidth: '44px', minHeight: '44px' }}
            onClick={onClose}
          >
            ✕
          </button>
        </div>

        {entries.length === 0 ? (
          <div className="card c" style={{ padding: '24px' }}>
            <p className="mu">এখনো কোনো ভয়েস বা চ্যাট অ্যাকশন লগ নেই</p>
          </div>
        ) : (
          <>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
              {entries.map((entry) => {
                const timeStr = new Date(entry.timestampMs).toLocaleTimeString('bn-BD', {
                  hour: '2-digit',
                  minute: '2-digit',
                });
                const badgeText =
                  entry.status === 'saved'
                    ? entry.quickSaved
                      ? 'দ্রুত সেভ'
                      : 'সেভ হয়েছে'
                    : entry.status === 'answered'
                      ? 'উত্তর'
                      : 'বাতিল';
                const badgeStyle: React.CSSProperties | undefined =
                  entry.status === 'cancelled'
                    ? { background: '#fff0ea', color: '#9c4308' }
                    : undefined;

                return (
                  <div key={entry.id} className="card" style={{ padding: '12px 14px' }}>
                    <div className="rw">
                      <small className="mu">{timeStr}</small>
                      <span className="bg" style={badgeStyle}>
                        {badgeText}
                      </span>
                    </div>
                    <b style={{ fontSize: '14.5px' }}>“{entry.rawText}”</b>
                    {entry.summaries.map((s, sIdx) => (
                      <small key={sIdx} className="mu">
                        • {s}
                      </small>
                    ))}
                    <button
                      type="button"
                      className="btn l"
                      style={{ minHeight: '44px', padding: '6px 12px', fontSize: '13px' }}
                      onClick={() => {
                        onClose();
                        onReplay(entry.rawText);
                      }}
                    >
                      আবার চালান
                    </button>
                  </div>
                );
              })}
            </div>

            <button
              type="button"
              className="btn r"
              style={{ minHeight: '44px' }}
              onClick={onClear}
            >
              সব লগ মুছুন
            </button>
          </>
        )}
      </div>
    </div>
  );
};
