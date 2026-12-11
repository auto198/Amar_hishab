import { auth } from './config';
import { updatePaymentEmailStatus } from './store';
import { getApiBaseUrl } from '../utils/bengali';

export interface NotifyEmailResult {
  ok: boolean;
  emailStatus: 'sent' | 'failed';
  emailError?: string;
}

export async function notifyAdminNewPayment(paymentId: string): Promise<NotifyEmailResult> {
  try {
    const user = auth.currentUser;
    if (!user) {
      await updatePaymentEmailStatus(paymentId, 'failed', 'not_signed_in');
      return { ok: false, emailStatus: 'failed', emailError: 'not_signed_in' };
    }
    const token = await user.getIdToken();
    const resp = await fetch(`${getApiBaseUrl()}/api/notify-payment`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ paymentId }),
      signal: AbortSignal.timeout(15_000),
    });

    const data = (await resp.json().catch(() => ({}))) as {
      ok?: boolean;
      emailStatus?: string;
      emailError?: string;
      persisted?: boolean;
    };

    const emailStatus: 'sent' | 'failed' = data.emailStatus === 'sent' ? 'sent' : 'failed';
    const emailError = data.emailError || (!resp.ok ? `HTTP_${resp.status}` : undefined);

    if (!data.persisted) {
      await updatePaymentEmailStatus(paymentId, emailStatus, emailError);
    }

    return { ok: emailStatus === 'sent', emailStatus, emailError };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'network_error';
    await updatePaymentEmailStatus(paymentId, 'failed', msg);
    return { ok: false, emailStatus: 'failed', emailError: msg };
  }
}

export async function resendAdminPaymentEmail(paymentId: string): Promise<NotifyEmailResult> {
  try {
    const user = auth.currentUser;
    if (!user) {
      return { ok: false, emailStatus: 'failed', emailError: 'not_signed_in' };
    }
    const token = await user.getIdToken();
    const resp = await fetch(`${getApiBaseUrl()}/api/admin/resend-payment-email`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ paymentId }),
      signal: AbortSignal.timeout(15_000),
    });
    const data = (await resp.json().catch(() => ({}))) as {
      ok?: boolean;
      emailStatus?: string;
      emailError?: string;
      persisted?: boolean;
    };
    const emailStatus: 'sent' | 'failed' = data.emailStatus === 'sent' ? 'sent' : 'failed';
    const emailError = data.emailError || (!resp.ok ? `HTTP_${resp.status}` : undefined);

    if (!data.persisted) {
      await updatePaymentEmailStatus(paymentId, emailStatus, emailError);
    }
    return { ok: emailStatus === 'sent', emailStatus, emailError };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'network_error';
    await updatePaymentEmailStatus(paymentId, 'failed', msg);
    return { ok: false, emailStatus: 'failed', emailError: msg };
  }
}

export async function notifyCustomerPaymentDecision(paymentId: string): Promise<void> {
  try {
    const user = auth.currentUser;
    if (!user) return;
    const token = await user.getIdToken();
    await fetch(`${getApiBaseUrl()}/api/admin/notify-customer-payment`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ paymentId }),
      signal: AbortSignal.timeout(12_000),
    });
  } catch {
    // Email notification failure never blocks approve/reject
  }
}
