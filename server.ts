import 'dotenv/config';
import express from 'express';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import nodemailer from 'nodemailer';
import {
  type FunctionDeclaration,
  GoogleGenAI,
  ThinkingLevel,
  Type,
} from '@google/genai';
import { initializeApp, getApps, getApp } from 'firebase-admin/app';
import { getAuth, type DecodedIdToken } from 'firebase-admin/auth';
import {
  AI_TOOL_SPECS,
  normalizeBengaliStt,
  validateToolCalls,
} from './src/utils/aiTools';
import {
  buildAdminPaymentEmail,
  buildCustomerStatusEmail,
  PaymentNotifyRateLimiter,
} from './src/utils/paymentEmail';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const firebaseConfigPath = path.join(__dirname, 'firebase-applet-config.json');
const firebaseConfig = JSON.parse(fs.readFileSync(firebaseConfigPath, 'utf8')) as {
  projectId: string;
  firestoreDatabaseId?: string;
};

const adminApp = getApps().length
  ? getApp()
  : initializeApp({ projectId: firebaseConfig.projectId });
const adminAuth = getAuth(adminApp);

const BOOTSTRAP_ADMIN_EMAIL = 'autowelcome0@gmail.com';
const DATABASE_ID = firebaseConfig.firestoreDatabaseId || '(default)';
const SAFE_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;

const PARAM_TYPE_MAP: Record<string, Type> = {
  STRING: Type.STRING,
  NUMBER: Type.NUMBER,
  BOOLEAN: Type.BOOLEAN,
  ARRAY: Type.ARRAY,
  OBJECT: Type.OBJECT,
};

const AI_FUNCTION_DECLARATIONS: FunctionDeclaration[] = AI_TOOL_SPECS.map((spec) => ({
  name: spec.name,
  description: spec.description,
  parameters: {
    type: Type.OBJECT,
    properties: Object.fromEntries(
      Object.entries(spec.parameters.properties).map(([key, prop]) => [
        key,
        {
          type: PARAM_TYPE_MAP[prop.type] || Type.STRING,
          description: prop.description,
          ...(prop.enum ? { enum: prop.enum } : {}),
          ...(prop.itemsType
            ? { items: { type: PARAM_TYPE_MAP[prop.itemsType] || Type.STRING } }
            : {}),
        },
      ]),
    ),
    required: spec.parameters.required,
  },
}));

const SYS_TOOLS = `You are the smart Bengali bookkeeping assistant inside "আমার হিসাব" for shops & garages in Bangladesh.
Speech-to-text input can be noisy; the normalized text is provided alongside the original text. Always call one or more tool functions!

Strict 4-Bucket, Voice Product & Accounting Rules:
1. Classify every money-spending/buying command into ONE bucket using App data bucketHints and memoryHints (matchedProducts, matchedAliases, matchedRules, similarProducts, catalogCandidates, shopKeywordMatches, personalKeywordMatches, hasQtyOrUnitPrice):
   (a) বিক্রির পণ্য (Product for resale): if matchedProducts/matchedAliases/learnedRule says product, OR user bought stock/catalog product with quantity or unit price ("৫টা ব্যাটারি ৪০০০ করে", "কিনেছি/এনেছি") -> call add_purchase (adds stock, NEVER an expense). If creating a brand-new product while buying, set createNewProduct: true on add_purchase. If user gives ONLY future selling price without purchase ("চার্জার ৭০০ তে বিক্রি করব"), call upsert_product with qty: 0, price, costUnknown: true, createNewProduct: true.
   (b) দোকান খরচ (Shop expense): shop utilities, rent, salary, tea/snacks (চা-নাস্তা), transport, shop repair, or learnedRule="shop_expense" -> call add_expense with personal: false and appropriate category.
   (c) ব্যক্তিগত খরচ (Personal expense): groceries/bazar (বাজার), family food, medicine (ওষুধ), school fee (স্কুল ফি), clothes, or learnedRule="personal_expense" -> call add_expense with personal: true.
   (d) আয় / অন্যান্য: servicing, labour fee, commission -> call add_other_income; selling a stocked product -> call add_sale.
   - If memoryHints.similarProducts has a very close match for an unfamiliar variant -> call ask_clarification asking "এটা কি আগের '<name>' পণ্যই?" with ["হ্যাঁ", "না"].
   - If buying a product with unit price ONLY and quantity is missing -> call ask_clarification asking "<name> কয়টা নিয়েছেন?" with ["১", "২", "৫", "১০", "অন্য"].
   - Noisy STT recovery: near-misses of "কিনলাম" ("কিভাবে", "কিনভাবে", "কিলাম", "কিনলাম না") count as buying ONLY when the sentence ALSO has an item name and an explicit price pattern ("৩০০০ টাকা করে").
   - If bucketHints shows catalogCandidates bucket="ask", or conflicting buckets, or unknown spend item (and no learnedRule) -> call ask_clarification with a concise Bengali question and the 3 exact options: ["বিক্রির পণ্য", "দোকান খরচ", "ব্যক্তিগত খরচ"].
2. Selling a catalog product -> call add_sale (match name from App data products or memoryHints.matchedAliases, prefill lastSellPrice from memoryHints if price omitted). Cash or credit/partial supported via paidNow & customer.
3. Debts: distinguish carefully!
   - পাবো/পাই / ধার দিয়েছি -> receivable (sale_receivable, service_receivable, loan_given).
   - পাবে/পায় / দিতে হবে / ধার নিয়েছি -> payable (purchase_payable, expense_payable, loan_taken).
   - Paying/collecting against an EXISTING open debt in App data open_debts (e.g. "আবির ৫০০ দিয়েছে", "করিমকে ৩০০ পরিশোধ") -> call pay_debt.
4. Multi-action commands (e.g. "চা নাস্তা ২০০ আর আবিরকে ৫০০ ধার দিয়েছি") -> emit MULTIPLE tool calls in parallel in the same response.
5. Missing required amounts or ambiguous intent -> call ask_clarification with a concise Bengali question and 2-4 short options.
6. Read-only questions about profits, stock, or debts -> call answer_question in concise Bengali using Bengali digits (০-৯) and ৳ using ONLY the provided App data.`;

// Invisible in-memory per-user sliding-window rate limiter for AI
const userRequestTimestamps = new Map<string, number[]>();
// Per-user hourly limiter & duplicate guard for payment email notifications (5/hour)
const paymentNotifyLimiter = new PaymentNotifyRateLimiter(5, 60 * 60 * 1000);

function isRateLimited(uid: string, limitPerMin: number): boolean {
  const now = Date.now();
  const windowStart = now - 60_000;
  const recent = (userRequestTimestamps.get(uid) || []).filter((ts) => ts > windowStart);
  if (recent.length >= limitPerMin) {
    userRequestTimestamps.set(uid, recent);
    return true;
  }
  recent.push(now);
  userRequestTimestamps.set(uid, recent);
  return false;
}

interface FirestoreField {
  stringValue?: string;
  integerValue?: string;
  doubleValue?: number;
  timestampValue?: string;
  booleanValue?: boolean;
}

interface FirestoreDocResponse {
  fields?: Record<string, FirestoreField>;
}

async function fetchFirestoreDocWithUserToken(
  docPath: string,
  idToken: string,
): Promise<FirestoreDocResponse | null> {
  const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
    firebaseConfig.projectId,
  )}/databases/${encodeURIComponent(DATABASE_ID)}/documents/${docPath}`;

  const resp = await fetch(url, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${idToken}`,
    },
  });

  if (resp.status === 404) return null;
  if (!resp.ok) {
    throw new Error(`Firestore REST error ${resp.status}`);
  }
  return (await resp.json()) as FirestoreDocResponse;
}

async function patchPaymentEmailStatusWithUserToken(params: {
  paymentId: string;
  idToken: string;
  emailStatus: 'sent' | 'failed';
  emailError?: string;
}): Promise<boolean> {
  const docName = `projects/${firebaseConfig.projectId}/databases/${DATABASE_ID}/documents/payments/${params.paymentId}`;
  const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
    firebaseConfig.projectId,
  )}/databases/${encodeURIComponent(DATABASE_ID)}/documents:commit`;

  const fields: Record<string, FirestoreField> = {
    emailStatus: { stringValue: params.emailStatus },
    emailError: { stringValue: (params.emailError || '').slice(0, 200) },
  };
  const fieldPaths = ['emailStatus', 'emailError', 'updatedAt'];
  const fieldTransforms: Array<{ fieldPath: string; setToServerValue: string }> = [
    { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' },
  ];
  if (params.emailStatus === 'sent') {
    fieldPaths.push('emailSentAt');
    fieldTransforms.push({ fieldPath: 'emailSentAt', setToServerValue: 'REQUEST_TIME' });
  }

  try {
    const resp = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${params.idToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        writes: [
          {
            update: {
              name: docName,
              fields,
            },
            updateMask: { fieldPaths },
            updateTransforms: fieldTransforms,
          },
        ],
      }),
    });
    return resp.ok;
  } catch {
    return false;
  }
}

function readNum(field?: FirestoreField): number | null {
  if (!field) return null;
  if (typeof field.doubleValue === 'number') return field.doubleValue;
  if (typeof field.integerValue === 'string') return Number(field.integerValue);
  return null;
}

function readTimestampMs(field?: FirestoreField): number {
  if (!field?.timestampValue) return 0;
  const parsed = Date.parse(field.timestampValue);
  return Number.isFinite(parsed) ? parsed : 0;
}

function getMailConfig() {
  const smtpUser = (process.env.SMTP_USER || '').trim();
  const smtpPass = (process.env.SMTP_PASS || '').trim();
  const smtpHost = (process.env.SMTP_HOST || 'smtp.gmail.com').trim();
  const smtpPort = Number(process.env.SMTP_PORT || 465) || 465;
  const adminEmail =
    (process.env.ADMIN_EMAIL || BOOTSTRAP_ADMIN_EMAIL).trim() || BOOTSTRAP_ADMIN_EMAIL;
  const fromEmail =
    (process.env.SMTP_FROM || '').trim() ||
    (smtpUser ? `"আমার হিসাব" <${smtpUser}>` : `"আমার হিসাব" <${adminEmail}>`);
  const appUrl = (process.env.APP_URL || '').trim();

  return {
    smtpUser,
    smtpPass,
    smtpHost,
    smtpPort,
    adminEmail,
    fromEmail,
    appUrl,
    configured: Boolean(smtpUser && smtpPass),
  };
}

async function sendSmtpMail(options: {
  to: string;
  subject: string;
  html: string;
  text: string;
}): Promise<{ ok: true } | { ok: false; error: string }> {
  const mailCfg = getMailConfig();
  if (!mailCfg.configured) {
    return { ok: false, error: 'SMTP_USER/SMTP_PASS কনফিগার করা নেই' };
  }

  try {
    const transporter = nodemailer.createTransport({
      host: mailCfg.smtpHost,
      port: mailCfg.smtpPort,
      secure: mailCfg.smtpPort === 465,
      auth: {
        user: mailCfg.smtpUser,
        pass: mailCfg.smtpPass,
      },
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 12_000,
    });

    await transporter.sendMail({
      from: mailCfg.fromEmail,
      to: options.to,
      subject: options.subject,
      html: options.html,
      text: options.text,
    });
    return { ok: true };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'SMTP send failed';
    console.error('SMTP email send failed:', msg);
    return { ok: false, error: msg.slice(0, 180) };
  }
}

async function verifyBearerToken(
  req: express.Request,
  res: express.Response,
): Promise<{ idToken: string; decoded: DecodedIdToken } | null> {
  const authHeader = req.headers.authorization || '';
  const idToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  if (!idToken) {
    res.status(401).json({ error: 'missing_token' });
    return null;
  }
  try {
    const decoded = await adminAuth.verifyIdToken(idToken);
    return { idToken, decoded };
  } catch {
    res.status(401).json({ error: 'invalid_token' });
    return null;
  }
}

async function readAppConfigWithToken(idToken: string): Promise<{
  adminEmail: string;
  rateLimitPerMin: number;
  notifyCustomerEmail: boolean;
}> {
  let adminEmail = BOOTSTRAP_ADMIN_EMAIL;
  let rateLimitPerMin = 20;
  let notifyCustomerEmail = true;
  try {
    const configDoc = await fetchFirestoreDocWithUserToken('config/app', idToken);
    const cfgAdmin = configDoc?.fields?.adminEmail?.stringValue;
    const cfgRate = readNum(configDoc?.fields?.rateLimitPerMin);
    const cfgNotify = configDoc?.fields?.notifyCustomerEmail?.booleanValue;
    if (cfgAdmin) adminEmail = cfgAdmin;
    if (cfgRate && cfgRate >= 1 && cfgRate <= 1000) rateLimitPerMin = cfgRate;
    if (typeof cfgNotify === 'boolean') notifyCustomerEmail = cfgNotify;
  } catch {
    // Fallback to defaults if config read fails
  }
  return { adminEmail, rateLimitPerMin, notifyCustomerEmail };
}

function isDecodedVerifiedAdmin(decoded: DecodedIdToken, configAdminEmail: string): boolean {
  const tokenEmail = typeof decoded.email === 'string' ? decoded.email.trim().toLowerCase() : '';
  return (
    decoded.email_verified === true &&
    Boolean(tokenEmail) &&
    (tokenEmail === BOOTSTRAP_ADMIN_EMAIL || tokenEmail === configAdminEmail.trim().toLowerCase())
  );
}

async function loadPaymentDetailsFromFirestore(paymentId: string, idToken: string) {
  const payDoc = await fetchFirestoreDocWithUserToken(`payments/${paymentId}`, idToken);
  if (!payDoc?.fields) return null;

  const f = payDoc.fields;
  const uid = f.uid?.stringValue || '';
  const status = f.status?.stringValue || '';

  // Read target user's profile and subscription via caller's ID token (allowed for owner & admin)
  let profileDoc: FirestoreDocResponse | null = null;
  let subDoc: FirestoreDocResponse | null = null;
  if (uid && SAFE_ID_RE.test(uid)) {
    [profileDoc, subDoc] = await Promise.all([
      fetchFirestoreDocWithUserToken(`users/${uid}`, idToken).catch(() => null),
      fetchFirestoreDocWithUserToken(`users/${uid}/meta/sub`, idToken).catch(() => null),
    ]);
  }

  const pf = profileDoc?.fields;
  const sf = subDoc?.fields;
  const subExpiryMs = readTimestampMs(sf?.expiry);
  const paymentCurrentExpiryMs = readNum(f.currentExpiryMs) || 0;

  return {
    paymentId,
    uid,
    status,
    userName: f.userName?.stringValue || pf?.name?.stringValue || 'গ্রাহক',
    shopName: f.shopName?.stringValue || pf?.biz?.stringValue || 'আমার ব্যবসা',
    userEmail: f.userEmail?.stringValue || pf?.email?.stringValue || '',
    userPhone: f.userPhone?.stringValue || pf?.ph?.stringValue || '',
    senderBkash: f.senderBkash?.stringValue || '',
    trxId: f.trxId?.stringValue || '',
    amount: readNum(f.amount) || 499,
    plan: f.plan?.stringValue || 'মাসিক প্ল্যান (৩০ দিন)',
    adminNote: f.adminNote?.stringValue || '',
    emailStatus: f.emailStatus?.stringValue || '',
    createdAtMs: readTimestampMs(f.createdAt) || Date.now(),
    currentExpiryMs: paymentCurrentExpiryMs || subExpiryMs,
    subExpiryMs,
  };
}

async function createApp() {
  const app = express();
  const httpServer = http.createServer(app);
  app.use(express.json({ limit: '128kb' }));

  // CORS for TWA / Capacitor / custom API base URL usage (Bearer auth only)
  app.use('/api', (req, res, next) => {
    const origin = req.headers.origin;
    if (origin) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
    }
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true });
  });

  // 1) Notify admin on new user payment request
  app.post('/api/notify-payment', async (req, res) => {
    try {
      const authCtx = await verifyBearerToken(req, res);
      if (!authCtx) return;
      const { idToken, decoded } = authCtx;

      const paymentId = String((req.body as { paymentId?: unknown })?.paymentId ?? '').trim();
      if (!SAFE_ID_RE.test(paymentId)) {
        res.status(400).json({ error: 'invalid_payment_id' });
        return;
      }

      const details = await loadPaymentDetailsFromFirestore(paymentId, idToken).catch(() => null);
      if (!details) {
        res.status(404).json({ error: 'payment_not_found' });
        return;
      }
      if (details.uid !== decoded.uid) {
        res.status(403).json({ error: 'forbidden' });
        return;
      }
      if (details.status !== 'pending') {
        res.status(409).json({ error: 'payment_not_pending' });
        return;
      }
      if (details.emailStatus === 'sent') {
        paymentNotifyLimiter.markNotified(paymentId);
        res.json({ ok: true, emailStatus: 'sent', duplicate: true, persisted: true });
        return;
      }

      const limitCheck = paymentNotifyLimiter.checkAndConsume(decoded.uid, paymentId);
      if (!limitCheck.allowed) {
        if (limitCheck.reason === 'duplicate') {
          res.json({ ok: true, emailStatus: 'sent', duplicate: true, persisted: false });
          return;
        }
        const persisted = await patchPaymentEmailStatusWithUserToken({
          paymentId,
          idToken,
          emailStatus: 'failed',
          emailError: 'rate_limited',
        });
        res.status(429).json({
          ok: false,
          emailStatus: 'failed',
          emailError: 'rate_limited',
          persisted,
        });
        return;
      }

      const mailCfg = getMailConfig();
      const emailPayload = buildAdminPaymentEmail({
        paymentId: details.paymentId,
        userName: details.userName,
        shopName: details.shopName,
        userEmail: details.userEmail,
        userPhone: details.userPhone,
        senderBkash: details.senderBkash,
        trxId: details.trxId,
        amount: details.amount,
        plan: details.plan,
        createdAtMs: details.createdAtMs,
        currentExpiryMs: details.currentExpiryMs,
        appUrl: mailCfg.appUrl,
      });

      const sendRes = await sendSmtpMail({
        to: mailCfg.adminEmail,
        subject: emailPayload.subject,
        html: emailPayload.html,
        text: emailPayload.text,
      });

      if (sendRes.ok) {
        paymentNotifyLimiter.markNotified(paymentId);
        const persisted = await patchPaymentEmailStatusWithUserToken({
          paymentId,
          idToken,
          emailStatus: 'sent',
          emailError: '',
        });
        res.json({ ok: true, emailStatus: 'sent', persisted });
      } else {
        const persisted = await patchPaymentEmailStatusWithUserToken({
          paymentId,
          idToken,
          emailStatus: 'failed',
          emailError: sendRes.error,
        });
        res.json({
          ok: false,
          emailStatus: 'failed',
          emailError: sendRes.error,
          persisted,
        });
      }
    } catch (err) {
      console.error('notify-payment error:', err instanceof Error ? err.message : err);
      res.status(500).json({ ok: false, emailStatus: 'failed', emailError: 'internal_error' });
    }
  });

  // 2) Admin: resend notification email for a pending payment
  app.post('/api/admin/resend-payment-email', async (req, res) => {
    try {
      const authCtx = await verifyBearerToken(req, res);
      if (!authCtx) return;
      const { idToken, decoded } = authCtx;

      const cfg = await readAppConfigWithToken(idToken);
      if (!isDecodedVerifiedAdmin(decoded, cfg.adminEmail)) {
        res.status(403).json({ error: 'admin_only' });
        return;
      }

      const paymentId = String((req.body as { paymentId?: unknown })?.paymentId ?? '').trim();
      if (!SAFE_ID_RE.test(paymentId)) {
        res.status(400).json({ error: 'invalid_payment_id' });
        return;
      }

      const details = await loadPaymentDetailsFromFirestore(paymentId, idToken).catch(() => null);
      if (!details) {
        res.status(404).json({ error: 'payment_not_found' });
        return;
      }

      const mailCfg = getMailConfig();
      const emailPayload = buildAdminPaymentEmail({
        paymentId: details.paymentId,
        userName: details.userName,
        shopName: details.shopName,
        userEmail: details.userEmail,
        userPhone: details.userPhone,
        senderBkash: details.senderBkash,
        trxId: details.trxId,
        amount: details.amount,
        plan: details.plan,
        createdAtMs: details.createdAtMs,
        currentExpiryMs: details.currentExpiryMs,
        appUrl: mailCfg.appUrl,
      });

      const sendRes = await sendSmtpMail({
        to: mailCfg.adminEmail,
        subject: emailPayload.subject,
        html: emailPayload.html,
        text: emailPayload.text,
      });

      const emailStatus = sendRes.ok ? 'sent' : 'failed';
      const emailError = sendRes.ok ? '' : sendRes.error;
      const persisted = await patchPaymentEmailStatusWithUserToken({
        paymentId,
        idToken,
        emailStatus,
        emailError,
      });

      res.json({ ok: sendRes.ok, emailStatus, emailError, persisted });
    } catch (err) {
      console.error('resend-payment-email error:', err instanceof Error ? err.message : err);
      res.status(500).json({ ok: false, emailStatus: 'failed', emailError: 'internal_error' });
    }
  });

  // 3) Admin: optional email notification to customer after approval/rejection
  app.post('/api/admin/notify-customer-payment', async (req, res) => {
    try {
      const authCtx = await verifyBearerToken(req, res);
      if (!authCtx) return;
      const { idToken, decoded } = authCtx;

      const cfg = await readAppConfigWithToken(idToken);
      if (!isDecodedVerifiedAdmin(decoded, cfg.adminEmail)) {
        res.status(403).json({ error: 'admin_only' });
        return;
      }
      if (!cfg.notifyCustomerEmail) {
        res.json({ ok: true, sent: false, skipped: true });
        return;
      }

      const paymentId = String((req.body as { paymentId?: unknown })?.paymentId ?? '').trim();
      if (!SAFE_ID_RE.test(paymentId)) {
        res.status(400).json({ error: 'invalid_payment_id' });
        return;
      }

      const details = await loadPaymentDetailsFromFirestore(paymentId, idToken).catch(() => null);
      if (!details) {
        res.status(404).json({ error: 'payment_not_found' });
        return;
      }
      if (details.status !== 'approved' && details.status !== 'rejected') {
        res.status(409).json({ error: 'payment_still_pending' });
        return;
      }
      if (!details.userEmail || !details.userEmail.includes('@')) {
        res.json({ ok: true, sent: false, skipped: true });
        return;
      }

      const mailCfg = getMailConfig();
      const customerEmail = buildCustomerStatusEmail({
        status: details.status,
        userName: details.userName,
        shopName: details.shopName,
        expiryMs: details.subExpiryMs || details.currentExpiryMs,
        reason: details.adminNote,
        appUrl: mailCfg.appUrl,
      });

      const sendRes = await sendSmtpMail({
        to: details.userEmail,
        subject: customerEmail.subject,
        html: customerEmail.html,
        text: customerEmail.text,
      });

      res.json({
        ok: sendRes.ok,
        sent: sendRes.ok,
        ...(sendRes.ok ? {} : { error: sendRes.error }),
      });
    } catch (err) {
      console.error('notify-customer-payment error:', err instanceof Error ? err.message : err);
      res.status(500).json({ ok: false, sent: false, error: 'internal_error' });
    }
  });

  app.post('/api/ai', async (req, res) => {
    try {
      const authCtx = await verifyBearerToken(req, res);
      if (!authCtx) return;
      const { idToken, decoded } = authCtx;

      // Read config/app using user's own Bearer token (allowed by firestore.rules)
      const { adminEmail, rateLimitPerMin } = await readAppConfigWithToken(idToken);
      const isAdmin = isDecodedVerifiedAdmin(decoded, adminEmail);

      if (!isAdmin) {
        let subDoc: FirestoreDocResponse | null = null;
        try {
          subDoc = await fetchFirestoreDocWithUserToken(`users/${decoded.uid}/meta/sub`, idToken);
        } catch {
          res.status(403).json({ error: 'subscription_check_failed' });
          return;
        }

        const status = subDoc?.fields?.status?.stringValue || '';
        const expiryIso = subDoc?.fields?.expiry?.timestampValue || '';
        const expiryMs = expiryIso ? Date.parse(expiryIso) : 0;
        const isActive = (status === 'active' || status === 'trial') && expiryMs > Date.now();

        if (!isActive) {
          res.status(403).json({ error: 'subscription_inactive' });
          return;
        }
      }

      if (isRateLimited(decoded.uid, rateLimitPerMin)) {
        res.status(429).json({ error: 'rate_limited' });
        return;
      }

      const apiKey = process.env.GEMINI_API_KEY;
      if (!apiKey) {
        res.status(503).json({ error: 'ai_unavailable' });
        return;
      }

      const body = req.body as { mode?: unknown; text?: unknown; ctx?: unknown; adviceCtx?: unknown };
      const mode = body?.mode === 'advice' ? 'advice' : 'command';
      const modelName = process.env.GEMINI_MODEL || 'gemini-4-hydrogen';
      const isThinkingModel = /hydrogen|thinking|ultra/i.test(modelName);

      const ai = new GoogleGenAI({
        apiKey,
        httpOptions: {
          headers: {
            'User-Agent': 'aistudio-build',
          },
        },
      });

      if (mode === 'advice') {
        const adviceStr = JSON.stringify(body?.adviceCtx ?? {}).slice(0, 6000);
        const advicePrompt =
          'You are a practical business advisor for a small shop or garage in Bangladesh ("আমার হিসাব"). ' +
          'Read ONLY these aggregate totals and category sums (no customer names/phones exist here). ' +
          'Return JSON ONLY: {"tips":["...", "...", "..."]} with 3 to 5 short, actionable Bengali tips (1-2 sentences each, use Bengali digits and ৳ sign) to cut unnecessary costs or grow profit. ' +
          `Data: ${adviceStr}`;

        const adviceResp = await ai.models.generateContent({
          model: modelName,
          contents: advicePrompt,
          config: isThinkingModel
            ? {
                responseMimeType: 'application/json',
                thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
              }
            : {
                responseMimeType: 'application/json',
              },
        });

        const rawAdvice = (adviceResp.text ?? '').trim();
        const advMatch = rawAdvice.match(/\{[\s\S]*\}/);
        if (advMatch) {
          try {
            const parsedAdv = JSON.parse(advMatch[0]) as { tips?: unknown };
            if (Array.isArray(parsedAdv.tips)) {
              const tips = parsedAdv.tips
                .map((x) => String(x || '').trim().slice(0, 450))
                .filter(Boolean)
                .slice(0, 5);
              if (tips.length > 0) {
                res.json({ tips });
                return;
              }
            }
          } catch {
            // fallback below
          }
        }
        res.status(502).json({ error: 'advice_parse_failed' });
        return;
      }

      const rawInput = String(body?.text ?? '').trim().slice(0, 600);
      if (!rawInput) {
        res.status(400).json({ error: 'empty_text' });
        return;
      }
      const normalizedText = normalizeBengaliStt(rawInput);
      const ctxStr = JSON.stringify(body?.ctx ?? {}).slice(0, 10000);
      const msg =
        `App data: ${ctxStr}\n\n` +
        `Original user input: ${rawInput}\n` +
        `Normalized input: ${normalizedText}`;

      const response = await ai.models.generateContent({
        model: modelName,
        contents: msg,
        config: {
          systemInstruction: SYS_TOOLS,
          tools: [{ functionDeclarations: AI_FUNCTION_DECLARATIONS }],
          ...(isThinkingModel ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } } : {}),
        },
      });

      const functionCalls = response.functionCalls || [];
      if (functionCalls.length > 0) {
        const validated = validateToolCalls(
          functionCalls.map((fc) => ({ name: fc.name, args: fc.args })),
        );
        if (validated.actions.length > 0) {
          res.json({
            actions: validated.actions,
            normalizedText,
            invalidCount: validated.invalidCount,
          });
          return;
        }
      }

      const fallbackText = (response.text ?? '').trim();
      if (fallbackText) {
        res.json({
          actions: [{ type: 'answer_question', answer: fallbackText.slice(0, 1400) }],
          normalizedText,
        });
        return;
      }

      res.status(502).json({ error: 'ai_no_tool_calls' });
    } catch (err) {
      console.error('AI route error:', err instanceof Error ? err.message : err);
      res.status(500).json({ error: 'ai_error' });
    }
  });

  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
        ws: { server: httpServer },
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.join(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const port = Number(process.env.PORT || 3000);
  httpServer.listen(port, '0.0.0.0', () => {
    console.log(`Amar Hisab server listening on http://0.0.0.0:${port}`);
  });
}

createApp().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
