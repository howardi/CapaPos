import type {
  AuthUser,
  BillingTransaction,
  CheckoutInit,
  LoginResponse,
  PlanId,
  PullPayload,
  PushResponse,
  RegisterRequest,
  RegisterResponse,
  ReceiptDownloadTrail,
  SignatureLink,
  SigningInvoice,
  SubscriptionSnapshot,
  SuperAdminKpis,
  SuperAdminTenant,
  SuperAdminTenantDetail,
  SyncEvent,
  SyncEntityType,
  SyncRecordResponse,
  VerifiedReceipt,
} from '../lib/types';

const configuredApiUrl = ((import.meta.env.VITE_API_URL as string | undefined) ?? '').trim().replace(/\/+$/, '');

// A production bundle must never point at a developer laptop: with VITE_API_URL unset the
// client falls back to same-origin, so a backend mounted on the deployed domain still works.
export const BASE_URL = configuredApiUrl || (import.meta.env.PROD ? '' : 'http://localhost:8000');

if (import.meta.env.PROD && !configuredApiUrl) {
  console.warn('[api] VITE_API_URL is not set — API requests will go to the current origin.');
}

export class ApiError extends Error {
  status: number;
  /**
   * Seconds the server asked us to wait, when it said. A public page has to be able to count the wait
   * down instead of quoting the response body back at a customer who cannot read arithmetic off it.
   */
  retryAfter: number | null;

  constructor(status: number, message: string, retryAfter: number | null = null) {
    super(message);
    this.status = status;
    this.retryAfter = retryAfter;
  }
}

type AuthStore = {
  token: string | null;
  onUnauthorized: () => void;
  refreshSession: (() => Promise<boolean>) | null;
};

const authStore: AuthStore = {
  token: null,
  onUnauthorized: () => {},
  refreshSession: null,
};

export function setAuthToken(token: string | null): void {
  authStore.token = token;
}

export function setUnauthorizedHandler(handler: () => void): void {
  authStore.onUnauthorized = handler;
}

/**
 * Installs the callback used the first time a call comes back 401. Returning true means
 * the handler swapped in a fresh access token, so the original request is replayed; the
 * offline session therefore survives a midnight expiry without the operator noticing.
 */
export function setRefreshHandler(handler: (() => Promise<boolean>) | null): void {
  authStore.refreshSession = handler;
}

async function sendRequest<T>(
  path: string,
  options: RequestInit,
  timeoutMs: number,
  canRefresh: boolean,
  binary = false,
): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(`${BASE_URL}${path}`, {
      ...options,
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        ...(authStore.token ? { Authorization: `Bearer ${authStore.token}` } : {}),
        ...options.headers,
      },
    });
    if (response.status === 401) {
      if (canRefresh && authStore.refreshSession && (await authStore.refreshSession())) {
        return sendRequest<T>(path, options, timeoutMs, false, binary);
      }
      authStore.onUnauthorized();
      throw new ApiError(401, 'Session expired. Please log in again.');
    }
    if (!response.ok) {
      let detail = `Request failed (${response.status})`;
      // Read the wait off the header rather than parsing it back out of a sentence: the body is the
      // copy, the header is the number, and only one of them is meant to be counted in.
      const stated = Number.parseInt(response.headers.get('retry-after') ?? '', 10);
      const retryAfter = Number.isFinite(stated) && stated >= 0 ? stated : null;
      try {
        const body = (await response.json()) as { detail?: unknown };
        if (typeof body.detail === 'string') detail = body.detail;
        else if (body.detail) detail = JSON.stringify(body.detail);
      } catch {
        /* non-JSON error body */
      }
      throw new ApiError(response.status, detail, retryAfter);
    }
    return (binary ? await response.arrayBuffer() : await response.json()) as T;
  } catch (error) {
    if (error instanceof ApiError) throw error;
    if (error instanceof DOMException && error.name === 'AbortError') {
      throw new ApiError(0, 'Request timed out');
    }
    throw new ApiError(0, 'Network unreachable');
  } finally {
    clearTimeout(timer);
  }
}

async function request<T>(path: string, options: RequestInit = {}, timeoutMs = 15000, binary = false): Promise<T> {
  return sendRequest<T>(path, options, timeoutMs, true, binary);
}

/** The auth endpoints themselves: a 401 there is the answer, not a token worth renewing. */
async function credentialRequest<T>(path: string, options: RequestInit, timeoutMs = 15000): Promise<T> {
  return sendRequest<T>(path, options, timeoutMs, false);
}

export const api = {
  login(username: string, password: string): Promise<LoginResponse> {
    return credentialRequest<LoginResponse>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    });
  },

  refresh(refreshToken: string): Promise<LoginResponse> {
    return credentialRequest<LoginResponse>('/api/auth/refresh', {
      method: 'POST',
      body: JSON.stringify({ refresh_token: refreshToken }),
    }, 20000);
  },

  register(body: RegisterRequest): Promise<RegisterResponse> {
    return credentialRequest<RegisterResponse>('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify(body),
    }, 20000);
  },

  health(): Promise<{ status: string; database: string; time: string }> {
    return request('/api/health', {}, 5000);
  },

  push(events: SyncEvent[]): Promise<PushResponse> {
    const body = {
      events: events.map((event) => ({
        client_event_id: event.client_event_id,
        entity_type: event.entity_type,
        action: event.action,
        payload: event.payload,
        created_at: event.created_at,
      })),
    };
    return request<PushResponse>('/api/sync/push', { method: 'POST', body: JSON.stringify(body) }, 30000);
  },

  pull(since: string): Promise<PullPayload> {
    const query = since ? `?since=${encodeURIComponent(since)}` : '';
    return request<PullPayload>(`/api/sync/pull${query}`, {}, 30000);
  },

  /** One tenant-scoped server copy, for diffing a conflict the push response did not carry. */
  syncRecord(entityType: SyncEntityType, recordId: string): Promise<SyncRecordResponse> {
    const query = new URLSearchParams({ entity_type: entityType, record_id: recordId });
    return request<SyncRecordResponse>(`/api/sync/record?${query.toString()}`, {}, 15000);
  },

  verifyReceipt(receiptCode: string): Promise<VerifiedReceipt> {
    return request<VerifiedReceipt>(`/api/verify/${encodeURIComponent(receiptCode)}`, {}, 15000);
  },

  /**
   * "The buyer took their copy". The server keeps the first timestamp and a running count, so the
   * shop can prove delivery of the receipt itself; no session, and no private field comes back.
   */
  reportReceiptDownload(receiptCode: string): Promise<ReceiptDownloadTrail> {
    return request<ReceiptDownloadTrail>(
      `/api/verify/${encodeURIComponent(receiptCode)}/downloaded`,
      { method: 'POST' },
      15000,
    );
  },

  /**
   * The buyer's mark on a receipt they are reading on their own phone. A receipt that already
   * carries one answers 409 rather than replacing it, so a stranger cannot close someone else's sale.
   */
  signReceipt(
    receiptCode: string,
    body: { customer_signature: string; customer_signed_name: string },
  ): Promise<{ status: string; signed_at: string; signed_name: string }> {
    return request<{ status: string; signed_at: string; signed_name: string }>(
      `/api/verify/${encodeURIComponent(receiptCode)}/sign`,
      { method: 'POST', body: JSON.stringify(body) },
      30000,
    );
  },

  /** A single-use link the customer opens on their own phone. Minting one needs the store's session. */
  createSignatureLink(saleId: string): Promise<SignatureLink> {
    return request<SignatureLink>(`/api/sales/${encodeURIComponent(saleId)}/signature-link`, { method: 'POST' }, 20000);
  },

  /** The two public calls below answer without a session, so a signed-in staff token is ignored. */
  signingInvoice(token: string): Promise<SigningInvoice> {
    return request<SigningInvoice>(`/api/public/sign/${encodeURIComponent(token)}`, {}, 15000);
  },

  submitSignature(
    token: string,
    body: { customer_signature: string; customer_signed_name: string },
  ): Promise<{ status: string; signed_at: string; signed_name: string }> {
    return request<{ status: string; signed_at: string; signed_name: string }>(
      `/api/public/sign/${encodeURIComponent(token)}`,
      { method: 'POST', body: JSON.stringify(body) },
      30000,
    );
  },

  /** The signed-in account's own picture; null removes it. No route reaches another user. */
  updateProfile(patch: { avatar_url: string | null }): Promise<AuthUser> {
    return request<AuthUser>('/api/auth/me', { method: 'PATCH', body: JSON.stringify(patch) });
  },

  createUser(input: {
    username: string;
    display_name: string;
    role: string;
    password: string;
    pin: string;
  }): Promise<unknown> {
    return request('/api/auth/users', { method: 'POST', body: JSON.stringify(input) });
  },

  updateUser(
    id: string,
    patch: { display_name?: string; role?: string; password?: string; pin?: string; active?: boolean },
  ): Promise<unknown> {
    return request(`/api/auth/users/${id}`, { method: 'PATCH', body: JSON.stringify(patch) });
  },

  listUsers(): Promise<Array<{ id: string; username: string; display_name: string; role: string; active: boolean }>> {
    return request('/api/auth/users');
  },

  /** Owner only. Resetting a password ends every session signed in with the old one. */
  resetUserPassword(id: string, password: string): Promise<unknown> {
    return request(`/api/auth/users/${id}/password`, { method: 'PATCH', body: JSON.stringify({ password }) });
  },

  /** Owner only. Till screens learn the PIN changed from a stamp, never from the new hash. */
  resetUserPin(id: string, pin: string): Promise<unknown> {
    return request(`/api/auth/users/${id}/pin`, { method: 'PATCH', body: JSON.stringify({ pin }) });
  },

  /** Owner only. Suspension blocks online sign-in and offline PIN unlock alike. */
  setUserStatus(id: string, active: boolean): Promise<unknown> {
    return request(`/api/auth/users/${id}/status`, { method: 'PATCH', body: JSON.stringify({ active }) });
  },

  /** Owner only. Soft delete, so past receipts, shifts and audit rows keep their author's name. */
  deleteUser(id: string): Promise<unknown> {
    return request(`/api/auth/users/${id}`, { method: 'DELETE' });
  },

  /**
   * Asks the server to confirm a named manager keyed their PIN for an override.
   *
   * Sent as a credential call so a rejection stays an answer about the PIN: the endpoint itself
   * replies 403 for a wrong PIN and 429 when throttled, but an expired access token would still be
   * a 401, and letting the refresh path swallow that would log a till out mid-sale.
   */
  verifyManagerPin(input: {
    manager_id: string;
    pin: string;
    reason?: string;
  }): Promise<{ valid: boolean; manager_id: string; manager_name: string; manager_role: string }> {
    return credentialRequest('/api/auth/verify-manager-pin', { method: 'POST', body: JSON.stringify(input) });
  },

  googleSheetsStatus(): Promise<{
    configured: boolean;
    authorized: boolean;
    linked_sheet_id: string;
    message: string;
  }> {
    return request('/api/integrations/google-sheets/status', {}, 15000);
  },

  googleSheetsAuthorizeUrl(): Promise<{ auth_url: string }> {
    return request('/api/integrations/google-sheets/authorize', {}, 15000);
  },

  googleSheetsExport(sheetId?: string): Promise<{ spreadsheet_id: string; tabs: string[] }> {
    return request(
      '/api/integrations/google-sheets/export',
      { method: 'POST', body: JSON.stringify(sheetId ? { sheet_id: sheetId } : {}) },
      60000,
    );
  },

  googleSheetsImport(sheetId?: string): Promise<{
    spreadsheet_id: string;
    tabs: Array<{ name: string; headers: string[]; rows: string[][] }>;
  }> {
    return request(
      '/api/integrations/google-sheets/import',
      { method: 'POST', body: JSON.stringify(sheetId ? { sheet_id: sheetId } : {}) },
      60000,
    );
  },

  /**
   * Reads a shared spreadsheet through the server and hands back the .xlsx bytes. Google's export
   * endpoints send no CORS headers, so a browser cannot read a sheet itself, and a whole workbook
   * is what lets the import wizard offer every tab of it in one pass.
   */
  googleSheetsFetch(url: string): Promise<ArrayBuffer> {
    return request<ArrayBuffer>(
      '/api/integrations/sheets/fetch',
      { method: 'POST', body: JSON.stringify({ url }) },
      20000,
      true,
    );
  },

  billingPlans(): Promise<SubscriptionSnapshot> {
    return request<SubscriptionSnapshot>('/api/billing/plans', {}, 15000);
  },

  billingSubscription(): Promise<SubscriptionSnapshot> {
    return request<SubscriptionSnapshot>('/api/billing/subscription', {}, 15000);
  },

  billingTransactions(): Promise<{ transactions: BillingTransaction[] }> {
    return request('/api/billing/transactions', {}, 15000);
  },

  billingCheckout(planId: PlanId, billingCycle: 'monthly' | 'annual'): Promise<CheckoutInit> {
    return request<CheckoutInit>('/api/billing/checkout', {
      method: 'POST',
      body: JSON.stringify({ plan_id: planId, billing_cycle: billingCycle }),
    });
  },

  billingVerify(reference: string): Promise<{ paid: boolean; applied: boolean }> {
    return request(`/api/billing/verify/${encodeURIComponent(reference)}`, {}, 30000);
  },

  billingChangePlan(planId: PlanId, billingCycle: 'monthly' | 'annual'): Promise<{ subscription: unknown }> {
    return request('/api/billing/change-plan', {
      method: 'POST',
      body: JSON.stringify({ plan_id: planId, billing_cycle: billingCycle }),
    });
  },

  billingCancel(): Promise<{ subscription: unknown }> {
    return request('/api/billing/cancel', { method: 'POST' });
  },

  superAdminKpis(): Promise<SuperAdminKpis> {
    return request<SuperAdminKpis>('/api/super-admin/kpis', {}, 15000);
  },

  superAdminTenants(params: { search?: string; plan?: string; status?: string }): Promise<{ tenants: SuperAdminTenant[] }> {
    const query = new URLSearchParams();
    if (params.search) query.set('search', params.search);
    if (params.plan) query.set('plan', params.plan);
    if (params.status) query.set('status', params.status);
    const qs = query.toString();
    return request(`/api/super-admin/tenants${qs ? `?${qs}` : ''}`, {}, 15000);
  },

  superAdminTenantDetail(tenantId: string): Promise<SuperAdminTenantDetail> {
    return request(`/api/super-admin/tenants/${encodeURIComponent(tenantId)}`, {}, 15000);
  },

  superAdminExtendTrial(tenantId: string, days: number): Promise<{ subscription: unknown }> {
    return request(`/api/super-admin/tenants/${encodeURIComponent(tenantId)}/trial/extend`, {
      method: 'POST',
      body: JSON.stringify({ days }),
    });
  },

  superAdminChangePlan(tenantId: string, planId: PlanId, billingCycle: 'monthly' | 'annual'): Promise<{ subscription: unknown }> {
    return request(`/api/super-admin/tenants/${encodeURIComponent(tenantId)}/plan`, {
      method: 'POST',
      body: JSON.stringify({ plan_id: planId, billing_cycle: billingCycle }),
    });
  },

  superAdminSetStatus(tenantId: string, status: 'active' | 'suspended'): Promise<{ subscription: unknown }> {
    return request(`/api/super-admin/tenants/${encodeURIComponent(tenantId)}/status`, {
      method: 'POST',
      body: JSON.stringify({ status }),
    });
  },
};
