import { sanitizePlayerSaveData, type PlayerSaveData } from '../engine/systems/SaveSystem';
import type {
  FishSpeciesId,
  LeaderboardResponse,
  UpgradeCategoryId,
} from '../types/environment';

const AUTH_STORAGE_KEY = 'ngudan_lachquen_auth_v1';

export interface PlayerProfile {
  id: number;
  username: string;
  displayName: string;
  boatCode: string;
}

export interface StoredAuthSession {
  token: string;
  player: PlayerProfile;
}

export interface AuthPayload {
  token: string;
  player: PlayerProfile;
  save: PlayerSaveData | null;
}

export interface CloudSaveResponse {
  player: PlayerProfile;
  save: PlayerSaveData | null;
  updatedAt: string | null;
}

export interface HealthCheckResult {
  online: boolean;
  postgres?: string;
  redis?: string;
}

export type ServerWakeStatus = 'waking' | 'online' | 'offline';

export interface ServerWakeProgress {
  attempt: number;
  elapsedSec: number;
  maxSec: number;
}

export type ApiResult<T> =
  | { ok: true; data: T }
  | { ok: false; status: number; error: string; networkError?: boolean };

/**
 * Resolves Backend base URL:
 * 1. Explicit `VITE_API_URL` env variable if provided.
 * 2. Otherwise `http://<window.location.hostname>:8080` so LAN mobile devices hit the host PC seamlessly.
 */
export function getApiBaseUrl(): string {
  const configured = import.meta.env.VITE_API_URL as string | undefined;
  if (configured && configured.trim().length > 0) {
    return configured.trim().replace(/\/+$/, '');
  }
  if (typeof window !== 'undefined' && window.location.hostname) {
    return `http://${window.location.hostname}:8080`;
  }
  return 'http://localhost:8080';
}

export function loadStoredAuthSession(): StoredAuthSession | null {
  try {
    const raw = localStorage.getItem(AUTH_STORAGE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    const obj = parsed as Record<string, unknown>;
    if (typeof obj.token !== 'string' || obj.token.length < 10) return null;
    const p = obj.player as Record<string, unknown> | undefined;
    if (
      !p ||
      typeof p.id !== 'number' ||
      typeof p.username !== 'string' ||
      typeof p.displayName !== 'string' ||
      typeof p.boatCode !== 'string'
    ) {
      return null;
    }
    return {
      token: obj.token,
      player: {
        id: p.id,
        username: p.username,
        displayName: p.displayName,
        boatCode: p.boatCode,
      },
    };
  } catch {
    return null;
  }
}

export function saveStoredAuthSession(session: StoredAuthSession): void {
  try {
    localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(session));
  } catch {
    // Ignore storage quota / private mode restrictions
  }
}

export function clearStoredAuthSession(): void {
  try {
    localStorage.removeItem(AUTH_STORAGE_KEY);
  } catch {
    // Ignore
  }
}

async function fetchJsonWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs = 5000,
): Promise<{ status: number; ok: boolean; json: unknown; networkError?: boolean }> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...init, signal: controller.signal });
    let json: unknown = null;
    try {
      json = await res.json();
    } catch {
      json = null;
    }
    return { status: res.status, ok: res.ok, json };
  } catch {
    return { status: 0, ok: false, json: null, networkError: true };
  } finally {
    window.clearTimeout(timer);
  }
}

function extractErrorMessage(json: unknown, fallback: string): string {
  if (json && typeof json === 'object' && 'error' in json) {
    const err = (json as Record<string, unknown>).error;
    if (typeof err === 'string' && err.trim().length > 0) return err;
  }
  return fallback;
}

export async function checkServerHealth(timeoutMs = 3800): Promise<HealthCheckResult> {
  const res = await fetchJsonWithTimeout(`${getApiBaseUrl()}/api/health`, { method: 'GET' }, timeoutMs);
  if (res.ok && res.json && typeof res.json === 'object') {
    const body = res.json as Record<string, unknown>;
    return {
      online: body.status === 'OK',
      postgres: typeof body.postgres === 'string' ? body.postgres : undefined,
      redis: typeof body.redis === 'string' ? body.redis : undefined,
    };
  }
  return { online: false };
}

function sleepAbortable(ms: number, signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) return Promise.resolve(false);
  return new Promise((resolve) => {
    const timer = window.setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve(true);
    }, ms);
    const onAbort = () => {
      window.clearTimeout(timer);
      resolve(false);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Render Free-Tier Cold-Start resilient health check:
 * Polls `/api/health` every `retryIntervalMs` (4s) up to `maxDurationMs` (60s)
 * before declaring the Cloud server Offline. Resolves immediately once healthy.
 */
export async function waitForServerHealth(options?: {
  retryIntervalMs?: number;
  maxDurationMs?: number;
  attemptTimeoutMs?: number;
  signal?: AbortSignal;
  onProgress?: (progress: ServerWakeProgress) => void;
}): Promise<HealthCheckResult & { aborted?: boolean }> {
  const retryIntervalMs = options?.retryIntervalMs ?? 4_000;
  const maxDurationMs = options?.maxDurationMs ?? 60_000;
  const attemptTimeoutMs = options?.attemptTimeoutMs ?? 3_800;
  const maxSec = Math.round(maxDurationMs / 1000);
  const signal = options?.signal;
  const startMs = Date.now();
  let attempt = 0;

  while (true) {
    if (signal?.aborted) {
      return { online: false, aborted: true };
    }

    attempt += 1;
    const elapsedBefore = Math.min(maxSec, Math.floor((Date.now() - startMs) / 1000));
    options?.onProgress?.({ attempt, elapsedSec: elapsedBefore, maxSec });

    const probeStart = Date.now();
    const res = await checkServerHealth(attemptTimeoutMs);
    if (signal?.aborted) {
      return { online: false, aborted: true };
    }
    if (res.online) {
      return res;
    }

    const totalElapsed = Date.now() - startMs;
    if (totalElapsed >= maxDurationMs) {
      options?.onProgress?.({ attempt, elapsedSec: maxSec, maxSec });
      return { online: false };
    }

    // Pace retries cleanly to every ~4 seconds (accounting for probe duration)
    const probeSpent = Date.now() - probeStart;
    const waitMs = Math.min(Math.max(400, retryIntervalMs - probeSpent), maxDurationMs - totalElapsed);
    const continued = await sleepAbortable(waitMs, signal);
    if (!continued) {
      return { online: false, aborted: true };
    }
  }
}

export async function registerAccount(payload: {
  username: string;
  password: string;
  displayName?: string;
  boatCode?: string;
}): Promise<ApiResult<AuthPayload>> {
  const res = await fetchJsonWithTimeout(
    `${getApiBaseUrl()}/api/auth/register`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    },
    12000,
  );
  if (res.networkError) {
    return {
      ok: false,
      status: 0,
      networkError: true,
      error: 'Không kết nối được máy chủ Cloud. Máy chủ có thể đang khởi động — vui lòng thử lại sau vài giây hoặc chọn Chơi Offline!',
    };
  }
  if (!res.ok) {
    return {
      ok: false,
      status: res.status,
      error: extractErrorMessage(res.json, 'Đăng ký thất bại. Vui lòng thử lại.'),
    };
  }
  const body = res.json as Record<string, unknown>;
  const player = body.player as PlayerProfile;
  const token = String(body.token ?? '');
  const save = body.save ? sanitizePlayerSaveData(body.save) : null;
  return { ok: true, data: { token, player, save } };
}

export async function loginAccount(payload: {
  username: string;
  password: string;
}): Promise<ApiResult<AuthPayload>> {
  const res = await fetchJsonWithTimeout(
    `${getApiBaseUrl()}/api/auth/login`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    },
    12000,
  );
  if (res.networkError) {
    return {
      ok: false,
      status: 0,
      networkError: true,
      error: 'Không kết nối được máy chủ Cloud. Máy chủ có thể đang khởi động — vui lòng thử lại sau vài giây hoặc chọn Chơi Offline!',
    };
  }
  if (!res.ok) {
    return {
      ok: false,
      status: res.status,
      error: extractErrorMessage(res.json, 'Đăng nhập thất bại.'),
    };
  }
  const body = res.json as Record<string, unknown>;
  const player = body.player as PlayerProfile;
  const token = String(body.token ?? '');
  const save = body.save ? sanitizePlayerSaveData(body.save) : null;
  return { ok: true, data: { token, player, save } };
}

export async function logoutAccount(token: string): Promise<void> {
  await fetchJsonWithTimeout(
    `${getApiBaseUrl()}/api/auth/logout`,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    },
    3000,
  );
}

export async function fetchCloudSave(token: string): Promise<ApiResult<CloudSaveResponse>> {
  const res = await fetchJsonWithTimeout(
    `${getApiBaseUrl()}/api/player/save`,
    {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}` },
    },
    5000,
  );
  if (res.networkError) {
    return {
      ok: false,
      status: 0,
      networkError: true,
      error: 'Mất kết nối máy chủ Cloud.',
    };
  }
  if (!res.ok) {
    return {
      ok: false,
      status: res.status,
      error: extractErrorMessage(res.json, 'Không thể tải dữ liệu lưu Cloud.'),
    };
  }
  const body = res.json as Record<string, unknown>;
  return {
    ok: true,
    data: {
      player: body.player as PlayerProfile,
      save: body.save ? sanitizePlayerSaveData(body.save) : null,
      updatedAt: typeof body.updatedAt === 'string' ? body.updatedAt : null,
    },
  };
}

export async function pushCloudSave(
  token: string,
  saveData: PlayerSaveData,
): Promise<ApiResult<{ updatedAt: string }>> {
  const res = await fetchJsonWithTimeout(
    `${getApiBaseUrl()}/api/player/save`,
    {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(saveData),
    },
    5000,
  );
  if (res.networkError) {
    return {
      ok: false,
      status: 0,
      networkError: true,
      error: 'Không kết nối được máy chủ Cloud.',
    };
  }
  if (!res.ok) {
    return {
      ok: false,
      status: res.status,
      error: extractErrorMessage(res.json, 'Đồng bộ Cloud thất bại.'),
    };
  }
  const body = res.json as Record<string, unknown>;
  return {
    ok: true,
    data: { updatedAt: typeof body.updatedAt === 'string' ? body.updatedAt : new Date().toISOString() },
  };
}

export interface EconomyActionResponse {
  ok: boolean;
  message: string;
  deltaVnd: number;
  soldKg: number;
  grossRevenueVnd?: number;
  marketDeltaVnd?: number;
  goldenBonusVnd?: number;
  maintenanceFeeVnd?: number;
  maintenanceFeeRate?: number;
  save: PlayerSaveData | null;
}

export async function fetchLeaderboard(
  by: 'money' | 'catch',
  limit = 10,
  token?: string | null,
): Promise<ApiResult<LeaderboardResponse>> {
  const headers: Record<string, string> = {};
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  const res = await fetchJsonWithTimeout(
    `${getApiBaseUrl()}/api/leaderboard?by=${encodeURIComponent(by)}&limit=${limit}`,
    { method: 'GET', headers },
    5000,
  );
  if (res.networkError) {
    return { ok: false, status: 0, networkError: true, error: 'Không kết nối được máy chủ BXH.' };
  }
  if (!res.ok || !res.json || typeof res.json !== 'object') {
    return {
      ok: false,
      status: res.status,
      error: extractErrorMessage(res.json, 'Không thể tải Bảng xếp hạng.'),
    };
  }
  return { ok: true, data: res.json as LeaderboardResponse };
}

async function postEconomyAction(
  path: string,
  token: string,
  payload: Record<string, unknown>,
): Promise<ApiResult<EconomyActionResponse>> {
  const res = await fetchJsonWithTimeout(
    `${getApiBaseUrl()}${path}`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(payload),
    },
    6000,
  );
  if (res.networkError) {
    return {
      ok: false,
      status: 0,
      networkError: true,
      error: 'Mất kết nối máy chủ khi xử lý giao dịch.',
    };
  }
  if (!res.ok) {
    return {
      ok: false,
      status: res.status,
      error: extractErrorMessage(res.json, 'Giao dịch không thành công.'),
    };
  }
  const body = (res.json ?? {}) as Record<string, unknown>;
  return {
    ok: true,
    data: {
      ok: Boolean(body.ok),
      message: typeof body.message === 'string' ? body.message : 'Giao dịch thành công.',
      deltaVnd: Number(body.deltaVnd) || 0,
      soldKg: Number(body.soldKg) || 0,
      grossRevenueVnd:
        body.grossRevenueVnd !== undefined ? Number(body.grossRevenueVnd) || 0 : undefined,
      marketDeltaVnd:
        body.marketDeltaVnd !== undefined ? Number(body.marketDeltaVnd) || 0 : undefined,
      goldenBonusVnd:
        body.goldenBonusVnd !== undefined ? Number(body.goldenBonusVnd) || 0 : undefined,
      maintenanceFeeVnd:
        body.maintenanceFeeVnd !== undefined ? Number(body.maintenanceFeeVnd) || 0 : undefined,
      maintenanceFeeRate:
        body.maintenanceFeeRate !== undefined ? Number(body.maintenanceFeeRate) || 0 : undefined,
      save: body.save ? sanitizePlayerSaveData(body.save) : null,
    },
  };
}

export async function economySellFish(
  token: string,
  speciesId?: FishSpeciesId,
): Promise<ApiResult<EconomyActionResponse>> {
  return postEconomyAction('/api/economy/sell', token, speciesId ? { speciesId } : {});
}

export async function economyRefill(
  token: string,
  payload: { type: 'fuel' | 'ice' | 'hull'; amount?: number; fillAll?: boolean },
): Promise<ApiResult<EconomyActionResponse>> {
  return postEconomyAction('/api/economy/refill', token, payload);
}

export async function economyUpgrade(
  token: string,
  upgradeKey: UpgradeCategoryId | 'shipTier2',
): Promise<ApiResult<EconomyActionResponse>> {
  return postEconomyAction('/api/economy/upgrade', token, { upgradeKey });
}

export async function economySettleRescue(
  token: string,
  mode: 'REFUEL_AT_SEA' | 'TOW_TO_PORT',
  wasHullFailure = false,
): Promise<ApiResult<EconomyActionResponse>> {
  return postEconomyAction('/api/economy/rescue', token, { mode, wasHullFailure });
}

export async function economyClaimDailyOrder(
  token: string,
  orderId: string,
): Promise<ApiResult<EconomyActionResponse>> {
  return postEconomyAction('/api/economy/claim-order', token, { orderId });
}

export async function resetCloudSave(
  token: string,
): Promise<ApiResult<{ save: PlayerSaveData | null }>> {
  const res = await fetchJsonWithTimeout(
    `${getApiBaseUrl()}/api/player/save/reset`,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    },
    5000,
  );
  if (res.networkError) {
    return { ok: false, status: 0, networkError: true, error: 'Không kết nối được máy chủ Cloud.' };
  }
  if (!res.ok) {
    return {
      ok: false,
      status: res.status,
      error: extractErrorMessage(res.json, 'Không thể đặt lại tài khoản Cloud.'),
    };
  }
  const body = (res.json ?? {}) as Record<string, unknown>;
  return {
    ok: true,
    data: { save: body.save ? sanitizePlayerSaveData(body.save) : null },
  };
}
