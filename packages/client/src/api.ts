import type {
  AdminAssignmentDto,
  AdminDto,
  AdminPersonDto,
  AdminRoleDto,
  AdminRoleRequest,
  ApiErrorBody,
  AuthResponse,
  ConversationDto,
  ConversationMemberDto,
  CreateGroupRequest,
  DevicePlatform,
  DirectoryBusinessDto,
  InvitePersonRequest,
  MeDto,
  MessageDto,
  MessagePage,
  NotificationDto,
  PersonSummaryDto,
  ShopSummary,
  UpdateMeRequest,
} from '@lemonfizz/shared';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly body: ApiErrorBody,
  ) {
    super(body.message);
    this.name = 'ApiError';
  }
}

export interface TokenStore {
  /** Current access token, if any. */
  getAccessToken(): string | null;
  setAccessToken(token: string | null): void;
  /**
   * Mobile: return the refresh token from secure storage.
   * Web: return null; the API reads the httpOnly cookie instead.
   */
  getRefreshToken(): Promise<string | null>;
  setRefreshToken(token: string | null): Promise<void>;
}

export interface ApiClientOptions {
  baseUrl: string;
  tokens: TokenStore;
  /** 'include' on web so the refresh cookie is sent cross-subdomain. */
  credentials?: RequestCredentials;
  /** Called when a refresh fails and the user must sign in again. */
  onSignedOut?: () => void;
  fetchImpl?: typeof fetch;
}

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export function createApiClient(options: ApiClientOptions) {
  const { baseUrl, tokens, credentials = 'omit', onSignedOut } = options;
  const doFetch = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
  let refreshing: Promise<string | null> | null = null;

  async function raw<T>(method: Method, path: string, body?: unknown, token?: string | null): Promise<T> {
    const headers: Record<string, string> = { accept: 'application/json' };
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (token) headers.authorization = `Bearer ${token}`;

    const res = await doFetch(`${baseUrl}${path}`, {
      method,
      headers,
      credentials,
      body: body === undefined ? undefined : JSON.stringify(body),
    });

    if (res.status === 204) return undefined as T;
    const text = await res.text();
    const json = text ? JSON.parse(text) : undefined;
    if (!res.ok) {
      throw new ApiError(
        res.status,
        (json as ApiErrorBody) ?? { error: 'http_error', message: res.statusText },
      );
    }
    return json as T;
  }

  /** Exchanges the refresh token for a new access token. Concurrent callers share one request. */
  async function refreshAccessToken(): Promise<string | null> {
    if (!refreshing) {
      refreshing = (async () => {
        try {
          const refreshToken = await tokens.getRefreshToken();
          const result = await raw<AuthResponse>(
            'POST',
            '/auth/refresh',
            refreshToken ? { refreshToken } : {},
          );
          tokens.setAccessToken(result.accessToken);
          await tokens.setRefreshToken(result.refreshToken);
          return result.accessToken;
        } catch (err) {
          if (err instanceof ApiError && (err.status === 401 || err.status === 400)) {
            tokens.setAccessToken(null);
            await tokens.setRefreshToken(null);
            onSignedOut?.();
            return null;
          }
          throw err;
        } finally {
          refreshing = null;
        }
      })();
    }
    return refreshing;
  }

  async function request<T>(method: Method, path: string, body?: unknown): Promise<T> {
    let token = tokens.getAccessToken();
    if (!token) token = await refreshAccessToken();
    try {
      return await raw<T>(method, path, body, token);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        const fresh = await refreshAccessToken();
        if (fresh) return raw<T>(method, path, body, fresh);
      }
      throw err;
    }
  }

  async function storeAuth(result: AuthResponse) {
    tokens.setAccessToken(result.accessToken);
    await tokens.setRefreshToken(result.refreshToken);
    return result;
  }

  const qs = (params: Record<string, string | number | undefined>) => {
    const entries = Object.entries(params).filter(([, v]) => v !== undefined) as [string, string | number][];
    return entries.length ? `?${new URLSearchParams(entries.map(([k, v]) => [k, String(v)]))}` : '';
  };

  return {
    refreshAccessToken,

    auth: {
      requestMagicLink: (email: string) => raw<void>('POST', '/auth/magic-link', { email }),
      verifyToken: async (token: string) =>
        storeAuth(await raw<AuthResponse>('POST', '/auth/verify', { token })),
      verifyCode: async (email: string, code: string) =>
        storeAuth(await raw<AuthResponse>('POST', '/auth/verify', { email, code })),
      /** Restores a session on app start. Returns null if the user needs to sign in. */
      resume: async (): Promise<MeDto | null> => {
        const token = await refreshAccessToken();
        if (!token) return null;
        return raw<MeDto>('GET', '/me', undefined, token);
      },
      signOut: async () => {
        const refreshToken = await tokens.getRefreshToken();
        try {
          await raw<void>(
            'POST',
            '/auth/logout',
            refreshToken ? { refreshToken } : {},
            tokens.getAccessToken(),
          );
        } finally {
          tokens.setAccessToken(null);
          await tokens.setRefreshToken(null);
        }
      },
    },

    me: () => request<MeDto>('GET', '/me'),
    updateMe: (changes: UpdateMeRequest) => request<MeDto>('PATCH', '/me', changes),
    shops: () => request<ShopSummary[]>('GET', '/shops'),
    directory: () => request<DirectoryBusinessDto[]>('GET', '/directory'),
    people: () => request<PersonSummaryDto[]>('GET', '/people'),

    conversations: {
      list: () => request<ConversationDto[]>('GET', '/conversations'),
      get: (id: string) => request<ConversationDto>('GET', `/conversations/${id}`),
      members: (id: string) => request<ConversationMemberDto[]>('GET', `/conversations/${id}/members`),
      openDirect: (userId: string) => request<ConversationDto>('POST', '/conversations/direct', { userId }),
      createGroup: (group: CreateGroupRequest) => request<ConversationDto>('POST', '/conversations', group),
      search: (q: string) => request<MessageDto[]>('GET', `/messages/search${qs({ q })}`),
      messages: (id: string, params: { before?: string; after?: string; limit?: number } = {}) =>
        request<MessagePage>('GET', `/conversations/${id}/messages${qs(params)}`),
      send: (id: string, body: string, clientId: string) =>
        request<MessageDto>('POST', `/conversations/${id}/messages`, { body, clientId }),
      markRead: (id: string, messageId: string) =>
        request<void>('POST', `/conversations/${id}/read`, { messageId }),
      mute: (id: string, mutedUntil: string | null) =>
        request<void>('PUT', `/conversations/${id}/mute`, { mutedUntil }),
    },

    notifications: {
      list: (params: { before?: string; limit?: number } = {}) =>
        request<NotificationDto[]>('GET', `/notifications${qs(params)}`),
      markRead: (id: string) => request<void>('POST', `/notifications/${id}/read`),
      markAllRead: () => request<void>('POST', '/notifications/read-all'),
    },

    admin: {
      roles: () => request<AdminRoleDto[]>('GET', '/admin/roles'),
      createRole: (role: AdminRoleRequest) => request<AdminRoleDto>('POST', '/admin/roles', role),
      updateRole: (id: string, role: AdminRoleRequest) =>
        request<AdminRoleDto>('PUT', `/admin/roles/${id}`, role),
      deleteRole: (id: string) => request<void>('DELETE', `/admin/roles/${id}`),
      admins: () => request<AdminDto[]>('GET', '/admin/admins'),
      people: () => request<AdminPersonDto[]>('GET', '/admin/people'),
      invite: (person: InvitePersonRequest) => request<AdminPersonDto>('POST', '/admin/people', person),
      setAssignments: (userId: string, assignments: AdminAssignmentDto[]) =>
        request<AdminDto>('PUT', `/admin/admins/${userId}`, { assignments }),
    },

    devices: {
      register: (platform: DevicePlatform, pushToken: string, appVersion?: string) =>
        request<void>('POST', '/devices', { platform, pushToken, appVersion }),
      unregister: (pushToken: string) => request<void>('POST', '/devices/unregister', { pushToken }),
    },
  };
}

export type ApiClient = ReturnType<typeof createApiClient>;

/** Collision-resistant id for optimistic messages (used as the idempotency key). */
export function newClientId(): string {
  const c = globalThis.crypto;
  if (c && 'randomUUID' in c) return c.randomUUID();
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}
