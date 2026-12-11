import type {
  AcceptApplicationRequest,
  AcceptResultDto,
  AddBusinessPersonRequest,
  AdminAssignmentDto,
  AdminDto,
  AdminPersonDto,
  AdminRoleDto,
  AdminRoleRequest,
  AgreementDto,
  AgreementHoursDto,
  AgreementRequest,
  AgreementTypeDto,
  AgreementTypeRequest,
  AnnouncementDto,
  AnnouncementRequest,
  ApiErrorBody,
  ApplicationDto,
  ApplicationRequest,
  ApplyOptionsDto,
  ArticleDto,
  ArticleRequest,
  AssignRequest,
  AttachmentDto,
  AuditPageDto,
  AuditQuery,
  AuthResponse,
  AvailabilityDto,
  AvailabilityRequest,
  AvailabilityRequestDto,
  AvailabilityRequestInput,
  AvailabilitySummaryDto,
  BlockDto,
  BlockOutRequest,
  BlockRequest,
  BusinessDetailDto,
  BusinessDocumentDto,
  BusinessDocumentRequest,
  BusinessSummaryDto,
  CalendarFeedDto,
  CalendarFeedStateDto,
  CandidateDto,
  CategoryRequest,
  CommitmentRequest,
  ConversationDto,
  ConversationMemberDto,
  CoverCandidateDto,
  CoverListDto,
  CoverRequestBody,
  CoverRequestDto,
  CreateBusinessRequest,
  CreateGroupRequest,
  CreateShiftRequest,
  CreateShopRequest,
  CreditRequest,
  DashboardDto,
  DeclineApplicationRequest,
  DevicePlatform,
  DirectoryBusinessDto,
  DraftProgressDto,
  DraftStatusDto,
  FeaturesDto,
  FillResultDto,
  FizzReplyDto,
  FizzRequest,
  FloorPlanRequest,
  FormAssignmentDto,
  FormDto,
  FormRequest,
  FormResponsesDto,
  GenerateBlockRequest,
  GenerateRequest,
  GroupDto,
  GroupRequest,
  HoursReportDto,
  ImportPeopleRequest,
  ImportResultDto,
  InterpretRuleRequest,
  InvitePersonRequest,
  KnowledgeCategoryDto,
  KnowledgeHubDto,
  LocationDto,
  MeDto,
  MessageDto,
  MessagePage,
  MyAvailabilityRequestDto,
  MyBusinessDto,
  MyFormDto,
  MyHoursDto,
  MyLimitsDto,
  MyLimitsRequest,
  MyRenewalDto,
  MyTaskDto,
  NamedRef,
  NotificationDto,
  OpeningHoursDto,
  OpeningHoursRequest,
  OpeningOverrideRequest,
  OpenShiftDto,
  PersonSummaryDto,
  PublishResultDto,
  ReceiptDto,
  RemoveLocationResultDto,
  RenewalAnswerDto,
  RenewalRequest,
  RenewalsDto,
  RentDto,
  RentRecordRequest,
  RentUpliftRequest,
  ResolveCoverRequest,
  RosterAccessRequest,
  RosterDto,
  RosterRequest,
  RosterRuleDto,
  RosterRunDto,
  RuleInterpretationDto,
  RuleRequest,
  SendFormRequest,
  SentAnnouncementDto,
  ShiftDto,
  ShopSummary,
  SignAgreementRequest,
  SpaceBoardDto,
  SpaceBoxRequest,
  SpaceDto,
  SpaceRequest,
  SystemStatusDto,
  TaskDto,
  TaskProgressDto,
  TaskRequest,
  UpdateBusinessRequest,
  UpdateMeRequest,
  UpdateShiftRequest,
  UpdateShopRequest,
  UpdateTaskRequest,
  UpdateVendorLoginRequest,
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
    // Form data (file uploads) sets its own content type, with the boundary.
    const isForm = typeof FormData !== 'undefined' && body instanceof FormData;
    if (body !== undefined && !isForm) headers['content-type'] = 'application/json';
    if (token) headers.authorization = `Bearer ${token}`;

    const res = await doFetch(`${baseUrl}${path}`, {
      method,
      headers,
      credentials,
      body: body === undefined ? undefined : isForm ? body : JSON.stringify(body),
    });

    if (res.status === 204) return undefined as T;
    const text = await res.text();
    let json: unknown;
    try {
      json = text ? JSON.parse(text) : undefined;
    } catch {
      // Not from the API: a proxy's error page, say. Only failures end up here in practice.
      json = undefined;
    }
    if (!res.ok) {
      throw new ApiError(
        res.status,
        (json as ApiErrorBody | undefined) ?? {
          error: 'http_error',
          message:
            res.status === 413
              ? 'That file is too big to send.'
              : res.statusText || 'Something went wrong. Please try again.',
        },
      );
    }
    if (json === undefined && text)
      throw new ApiError(res.status, { error: 'bad_response', message: 'Unexpected reply from the server.' });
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
    /** How the system is doing: for the owner and admins who manage the team. */
    systemStatus: () => request<SystemStatusDto>('GET', '/admin/status'),
    /** Fizz, the assistant: send the recent conversation, get a reply with anything to confirm. */
    fizz: (body: FizzRequest) => request<FizzReplyDto>('POST', '/fizz', body),
    updateMe: (changes: UpdateMeRequest) => request<MeDto>('PATCH', '/me', changes),
    /** The businesses I belong to: people, shops, hours and who's on which shift. */
    myBusinesses: () => request<MyBusinessDto[]>('GET', '/me/businesses'),
    /** Joining the collective: the public form, and admins deciding. */
    applications: {
      options: () => request<ApplyOptionsDto>('GET', '/apply/options'),
      apply: (body: ApplicationRequest) => request<void>('POST', '/applications', body),
      list: (status: 'new' | 'waiting' | 'accepted' | 'declined' | 'all' = 'new') =>
        request<ApplicationDto[]>('GET', `/applications${qs({ status })}`),
      accept: (id: string, body: AcceptApplicationRequest) =>
        request<AcceptResultDto>('POST', `/applications/${id}/accept`, body),
      /** Onto the waiting list for a space. */
      wait: (id: string) => request<ApplicationDto>('POST', `/applications/${id}/wait`),
      decline: (id: string, body: DeclineApplicationRequest) =>
        request<ApplicationDto>('POST', `/applications/${id}/decline`, body),
    },
    /** A business's insurance, licences and certificates, with when they run out. */
    businessDocuments: {
      list: (businessId: string) =>
        request<BusinessDocumentDto[]>('GET', `/businesses/${businessId}/documents`),
      create: (businessId: string, body: BusinessDocumentRequest) =>
        request<BusinessDocumentDto>('POST', `/businesses/${businessId}/documents`, body),
      update: (id: string, body: BusinessDocumentRequest) =>
        request<BusinessDocumentDto>('PUT', `/business-documents/${id}`, body),
      remove: (id: string) => request<void>('DELETE', `/business-documents/${id}`),
    },
    /** Spaces, agreement types and agreements (confidential), and what they mean for a block. */
    agreements: {
      types: () => request<AgreementTypeDto[]>('GET', '/agreement-types'),
      /** Names only, for choosing who forms and tasks go to. */
      typeNames: () => request<NamedRef[]>('GET', '/agreement-types/names'),
      createType: (body: AgreementTypeRequest) => request<AgreementTypeDto>('POST', '/agreement-types', body),
      updateType: (id: string, body: AgreementTypeRequest) =>
        request<AgreementTypeDto>('PATCH', `/agreement-types/${id}`, body),
      removeType: (id: string) => request<void>('DELETE', `/agreement-types/${id}`),
      spaces: (shopId: string) => request<SpaceDto[]>('GET', `/shops/${shopId}/spaces`),
      createSpace: (shopId: string, body: SpaceRequest) =>
        request<SpaceDto>('POST', `/shops/${shopId}/spaces`, body),
      updateSpace: (id: string, body: SpaceRequest) => request<SpaceDto>('PATCH', `/spaces/${id}`, body),
      removeSpace: (id: string) => request<void>('DELETE', `/spaces/${id}`),
      forBusiness: (businessId: string) =>
        request<AgreementDto[]>('GET', `/businesses/${businessId}/agreements`),
      create: (businessId: string, body: AgreementRequest) =>
        request<AgreementDto>('POST', `/businesses/${businessId}/agreements`, body),
      update: (id: string, body: AgreementRequest) => request<AgreementDto>('PUT', `/agreements/${id}`, body),
      remove: (id: string) => request<void>('DELETE', `/agreements/${id}`),
      /** Ask the business to read and sign it in the app. */
      requestSignature: (id: string) => request<AgreementDto>('POST', `/agreements/${id}/request-signature`),
      /** For the business's people: sign it, with their typed name. */
      sign: (id: string, body: SignAgreementRequest) =>
        request<AgreementDto>('POST', `/agreements/${id}/sign`, body),
      blockHours: (blockId: string) =>
        request<AgreementHoursDto>('GET', `/blocks/${blockId}/agreement-hours`),
      applyBlockHours: (blockId: string, businessIds?: string[]) =>
        request<AgreementHoursDto>('POST', `/blocks/${blockId}/agreement-hours`, { businessIds }),
      rent: (blockId: string) => request<RentDto>('GET', `/blocks/${blockId}/rent`),
      /** A shop's spaces, and who comes and goes in a block. */
      spaceBoard: (shopId: string, blockId?: string) =>
        request<SpaceBoardDto>('GET', `/shops/${shopId}/space-board${qs({ blockId })}`),
      setFloorPlan: (shopId: string, body: FloorPlanRequest) =>
        request<SpaceBoardDto>('PUT', `/shops/${shopId}/floor-plan`, body),
      placeSpace: (spaceId: string, body: SpaceBoxRequest) =>
        request<{ ok: true }>('PUT', `/spaces/${spaceId}/box`, body),
      exportSpaceBoard: (shopId: string, blockId?: string) =>
        request<{ fileName: string; csv: string }>(
          'GET',
          `/shops/${shopId}/space-board/export${qs({ blockId })}`,
        ),
      setRentUplift: (blockId: string, body: RentUpliftRequest) =>
        request<RentDto>('PUT', `/blocks/${blockId}/rent/uplift`, body),
      /** A change to a business's rent for the block, and what it has paid. */
      recordRent: (blockId: string, businessId: string, body: RentRecordRequest) =>
        request<RentDto>('PUT', `/blocks/${blockId}/rent/${businessId}`, body),
      /** For a vendor: renewal deadlines coming up, with their agreements and answers. */
      myRenewals: () => request<MyRenewalDto[]>('GET', '/me/renewals'),
      answerRenewal: (agreementId: string, blockId: string, body: RenewalRequest) =>
        request<RenewalAnswerDto>('PUT', `/agreements/${agreementId}/renewal`, { ...body, blockId }),
      renewals: (blockId: string) => request<RenewalsDto>('GET', `/blocks/${blockId}/renewals`),
      endLeavers: (blockId: string) =>
        request<RenewalsDto & { ended: number }>('POST', `/blocks/${blockId}/renewals/end-leavers`),
      exportRent: (blockId: string) =>
        request<{ fileName: string; csv: string }>('GET', `/blocks/${blockId}/rent/export`),
    },
    availabilityRequests: {
      /** Open requests for me to check my availability. */
      mine: () => request<MyAvailabilityRequestDto[]>('GET', '/me/availability-requests'),
      /** Before drafting: who has never entered availability, and the last request's progress. */
      summary: (shopId: string) =>
        request<AvailabilitySummaryDto>('GET', `/shops/${shopId}/availability-summary`),
      /** Recent requests at a shop, with who has checked. */
      list: (shopId: string) =>
        request<AvailabilityRequestDto[]>('GET', `/shops/${shopId}/availability-requests`),
      send: (shopId: string, body: AvailabilityRequestInput) =>
        request<AvailabilityRequestDto>('POST', `/shops/${shopId}/availability-requests`, body),
    },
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
      send: (id: string, body: string, clientId: string, attachmentIds: string[] = []) =>
        request<MessageDto>('POST', `/conversations/${id}/messages`, { body, clientId, attachmentIds }),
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
      audit: (query: AuditQuery = {}) =>
        request<AuditPageDto>(
          'GET',
          `/admin/audit${qs({ before: query.before, action: query.action, actorId: query.actorId, targetId: query.targetId, limit: query.limit })}`,
        ),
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

    businesses: {
      list: () => request<BusinessSummaryDto[]>('GET', '/businesses'),
      /** The businesses I manage as a CSV spreadsheet (recorded in the audit log). */
      export: () => request<{ fileName: string; csv: string }>('GET', '/businesses/export'),
      get: (id: string) => request<BusinessDetailDto>('GET', `/businesses/${id}`),
      create: (business: CreateBusinessRequest) =>
        request<BusinessDetailDto>('POST', '/businesses', business),
      update: (id: string, changes: UpdateBusinessRequest) =>
        request<BusinessDetailDto>('PATCH', `/businesses/${id}`, changes),
      setShops: (id: string, shopIds: string[]) =>
        request<BusinessDetailDto>('PUT', `/businesses/${id}/shops`, { shopIds }),
      remove: (id: string) => request<void>('DELETE', `/businesses/${id}`),
      addPerson: (id: string, person: AddBusinessPersonRequest) =>
        request<BusinessDetailDto>('POST', `/businesses/${id}/people`, person),
      setRole: (id: string, userId: string, role: 'primary' | 'member') =>
        request<BusinessDetailDto>('PATCH', `/businesses/${id}/people/${userId}`, { role }),
      removePerson: (id: string, userId: string) =>
        request<BusinessDetailDto>('DELETE', `/businesses/${id}/people/${userId}`),
      updateLogin: (userId: string, changes: UpdateVendorLoginRequest) =>
        request<void>('PATCH', `/vendor-logins/${userId}`, changes),
      resendInvite: (userId: string) => request<void>('POST', `/vendor-logins/${userId}/invite`),
    },

    rosters: {
      list: () => request<RosterDto[]>('GET', '/rosters'),
      create: (roster: RosterRequest) => request<RosterDto>('POST', '/rosters', roster),
      update: (id: string, roster: RosterRequest) => request<RosterDto>('PUT', `/rosters/${id}`, roster),
      remove: (id: string) => request<void>('DELETE', `/rosters/${id}`),
      setAccess: (id: string, access: RosterAccessRequest) =>
        request<RosterDto>('PUT', `/rosters/${id}/access`, access),
      shifts: (id: string, from: string, to: string) =>
        request<ShiftDto[]>('GET', `/rosters/${id}/shifts${qs({ from, to })}`),
      createShift: (id: string, shift: CreateShiftRequest) =>
        request<ShiftDto>('POST', `/rosters/${id}/shifts`, shift),
      publish: (id: string, from: string, to: string) =>
        request<PublishResultDto>('POST', `/rosters/${id}/publish`, { from, to }),
      fill: (id: string, from: string, to: string) =>
        request<FillResultDto>('POST', `/rosters/${id}/fill`, { from, to }),
      /** Drafts the dates with the rostering engine, replacing unlocked drafts. */
      /** Starts a draft in the background; follow it with draftStatus. */
      generate: (id: string, body: GenerateRequest) =>
        request<DraftProgressDto>('POST', `/rosters/${id}/generate`, body),
      /** The rest of a block, in parts of up to four weeks, one after another. */
      generateBlock: (id: string, body: GenerateBlockRequest) =>
        request<DraftProgressDto>('POST', `/rosters/${id}/generate-block`, body),
      /** The draft being made for this roster now, if any. */
      drafting: (id: string) =>
        request<{ progress: DraftProgressDto | null }>('GET', `/rosters/${id}/drafting`),
      draftStatus: (id: string, runId: string) =>
        request<DraftStatusDto>('GET', `/rosters/${id}/runs/${runId}/status`),
      /** Stops a draft early, keeping the best one found so far. */
      stopDraft: (id: string, runId: string) =>
        request<DraftStatusDto>('POST', `/rosters/${id}/runs/${runId}/stop`),
      runs: (id: string) => request<RosterRunDto[]>('GET', `/rosters/${id}/runs`),
      /** A roster's shifts for a date range as a CSV spreadsheet (recorded in the audit log). */
      export: (id: string, from: string, to: string) =>
        request<{ fileName: string; csv: string }>('GET', `/rosters/${id}/export${qs({ from, to })}`),
      /** A plain-English summary of a draft (AI), kept with it. */
      explainRun: (id: string, runId: string) =>
        request<{ explanation: string }>('POST', `/rosters/${id}/runs/${runId}/explain`),
    },

    shifts: {
      /** Every roster's shifts in a range that the admin can see. */
      list: (params: { from: string; to: string; shopId?: string }) =>
        request<ShiftDto[]>('GET', `/shifts${qs(params)}`),
      update: (id: string, changes: UpdateShiftRequest) =>
        request<ShiftDto>('PATCH', `/shifts/${id}`, changes),
      remove: (id: string) => request<void>('DELETE', `/shifts/${id}`),
      assign: (id: string, assignment: AssignRequest) =>
        request<ShiftDto>('PUT', `/shifts/${id}/assignment`, assignment),
      unassign: (id: string, reopen = false) =>
        request<ShiftDto>('DELETE', `/shifts/${id}/assignment${qs({ reopen: String(reopen) })}`),
      candidates: (id: string) => request<CandidateDto[]>('GET', `/shifts/${id}/candidates`),
      claim: (id: string) => request<ShiftDto>('POST', `/shifts/${id}/claim`),
    },

    myShifts: {
      list: (params: { from?: string; to?: string } = {}) =>
        request<ShiftDto[]>('GET', `/me/shifts${qs(params)}`),
      acknowledge: (shiftIds: string[]) => request<void>('POST', '/me/shifts/acknowledge', { shiftIds }),
      open: () => request<OpenShiftDto[]>('GET', '/me/open-shifts'),
      hours: () => request<MyHoursDto[]>('GET', '/me/hours'),
    },

    features: () => request<FeaturesDto>('GET', '/features'),

    knowledge: {
      hub: (query: { q?: string; categoryId?: string } = {}) => {
        const params = new URLSearchParams();
        if (query.q) params.set('q', query.q);
        if (query.categoryId) params.set('categoryId', query.categoryId);
        const qs = params.toString();
        return request<KnowledgeHubDto>('GET', `/knowledge${qs ? `?${qs}` : ''}`);
      },
      article: (id: string) => request<ArticleDto>('GET', `/knowledge/articles/${id}`),
      createArticle: (body: ArticleRequest) => request<ArticleDto>('POST', '/knowledge/articles', body),
      updateArticle: (id: string, body: ArticleRequest) =>
        request<ArticleDto>('PUT', `/knowledge/articles/${id}`, body),
      removeArticle: (id: string) => request<void>('DELETE', `/knowledge/articles/${id}`),
      createCategory: (body: CategoryRequest) =>
        request<KnowledgeCategoryDto>('POST', '/knowledge/categories', body),
      updateCategory: (id: string, body: CategoryRequest) =>
        request<KnowledgeCategoryDto>('PUT', `/knowledge/categories/${id}`, body),
      removeCategory: (id: string) => request<void>('DELETE', `/knowledge/categories/${id}`),
    },

    announcements: {
      /** What I've been sent and that hasn't expired. */
      list: () => request<AnnouncementDto[]>('GET', '/announcements'),
      read: (id: string) => request<void>('POST', `/announcements/${id}/read`),
      acknowledge: (id: string) => request<void>('POST', `/announcements/${id}/acknowledge`),
      /** Publishers: drafts, scheduled and sent, with read and acknowledgement counts. */
      sent: () => request<SentAnnouncementDto[]>('GET', '/announcements/sent'),
      create: (body: AnnouncementRequest) => request<SentAnnouncementDto>('POST', '/announcements', body),
      update: (id: string, body: AnnouncementRequest) =>
        request<SentAnnouncementDto>('PUT', `/announcements/${id}`, body),
      remove: (id: string) => request<void>('DELETE', `/announcements/${id}`),
      receipts: (id: string) => request<ReceiptDto[]>('GET', `/announcements/${id}/receipts`),
    },

    cover: {
      /** Requests I made, ones waiting for my answer, and (admins) open ones at my shops. */
      list: () => request<CoverListDto>('GET', '/cover'),
      /** Unable to work this shift. */
      request: (shiftId: string, body: CoverRequestBody) =>
        request<CoverRequestDto>('POST', `/shifts/${shiftId}/cover`, body),
      candidates: (shiftId: string) =>
        request<CoverCandidateDto[]>('GET', `/shifts/${shiftId}/cover-candidates`),
      swapOptions: (shiftId: string) => request<ShiftDto[]>('GET', `/shifts/${shiftId}/swap-options`),
      accept: (id: string) => request<CoverRequestDto>('POST', `/cover/${id}/accept`),
      decline: (id: string) => request<CoverRequestDto>('POST', `/cover/${id}/decline`),
      withdraw: (id: string) => request<CoverRequestDto>('POST', `/cover/${id}/withdraw`),
      /** Paid cover: offer to take it, take the offer back, or (the vendor) choose an offer. */
      offer: (id: string, note?: string | null) =>
        request<CoverRequestDto>('POST', `/cover/${id}/offer`, { note: note ?? null }),
      withdrawOffer: (id: string) => request<void>('DELETE', `/cover/${id}/offer`),
      choose: (id: string, offerId: string) =>
        request<CoverRequestDto>('POST', `/cover/${id}/choose`, { offerId }),
      /** Admins: put someone on the shift (userId) or close the request (null). */
      resolve: (id: string, body: ResolveCoverRequest) =>
        request<CoverRequestDto>('POST', `/cover/${id}/resolve`, body),
    },

    rules: {
      /** Reads rules from a plain-English description (AI). Suggestions only; saves nothing. */
      interpret: (body: InterpretRuleRequest) =>
        request<RuleInterpretationDto>('POST', '/rules/interpret', body),
      /** Rules that apply at a shop: its own and every-shop rules. */
      list: (shopId: string) => request<RosterRuleDto[]>('GET', `/rules?shopId=${shopId}`),
      create: (body: RuleRequest) => request<RosterRuleDto>('POST', '/rules', body),
      update: (id: string, body: RuleRequest) => request<RosterRuleDto>('PUT', `/rules/${id}`, body),
      remove: (id: string) => request<void>('DELETE', `/rules/${id}`),
    },

    calendar: {
      feed: () => request<CalendarFeedStateDto>('GET', '/me/calendar-feed'),
      /** Makes a private calendar link, replacing any earlier one (which stops working). */
      createFeed: () => request<CalendarFeedDto>('POST', '/me/calendar-feed'),
      removeFeed: () => request<void>('DELETE', '/me/calendar-feed'),
    },

    availability: {
      mine: () => request<AvailabilityDto>('GET', '/me/availability'),
      save: (availability: AvailabilityRequest) =>
        request<AvailabilityDto>('PUT', '/me/availability', availability),
      /** Their own firm limits and the hours they'd like a week. */
      limits: () => request<MyLimitsDto>('GET', '/me/limits'),
      saveLimits: (body: MyLimitsRequest) => request<MyLimitsDto>('PUT', '/me/limits', body),
      /** Marks whole days as unavailable, keeping everything else. */
      blockOut: (body: BlockOutRequest) =>
        request<AvailabilityDto>('POST', '/me/availability/block-out', body),
      of: (userId: string) => request<AvailabilityDto>('GET', `/people/${userId}/availability`),
    },

    hours: {
      report: (blockId: string) => request<HoursReportDto>('GET', `/hours${qs({ blockId })}`),
      setCommitment: (commitment: CommitmentRequest) =>
        request<HoursReportDto>('PUT', '/hours/commitments', commitment),
      credit: (assignmentId: string, credit: CreditRequest) =>
        request<ShiftDto>('PATCH', `/assignments/${assignmentId}/credit`, credit),
      /** The report as a CSV for Excel. */
      export: (blockId: string) =>
        request<{ fileName: string; csv: string }>('GET', `/hours/export${qs({ blockId })}`),
    },

    settings: {
      locations: () => request<LocationDto[]>('GET', '/locations'),
      createShop: (shop: CreateShopRequest) => request<ShopSummary>('POST', '/shops', shop),
      updateShop: (id: string, changes: UpdateShopRequest) =>
        request<LocationDto>('PATCH', `/shops/${id}`, changes),
      /** Deletes an unused location, or closes one with history. */
      removeShop: (id: string) => request<RemoveLocationResultDto>('DELETE', `/shops/${id}`),
      groups: () => request<GroupDto[]>('GET', '/groups'),
      createGroup: (group: GroupRequest) => request<GroupDto>('POST', '/groups', group),
      updateGroup: (id: string, group: GroupRequest) => request<GroupDto>('PUT', `/groups/${id}`, group),
      deleteGroup: (id: string) => request<void>('DELETE', `/groups/${id}`),
      blocks: (shopId?: string) => request<BlockDto[]>('GET', `/blocks${qs({ shopId })}`),
      createBlock: (block: BlockRequest) => request<BlockDto>('POST', '/blocks', block),
      updateBlock: (id: string, block: BlockRequest) => request<BlockDto>('PUT', `/blocks/${id}`, block),
      deleteBlock: (id: string) => request<void>('DELETE', `/blocks/${id}`),
      openingHours: (shopId: string) => request<OpeningHoursDto>('GET', `/shops/${shopId}/opening-hours`),
      saveOpeningHours: (shopId: string, hours: OpeningHoursRequest) =>
        request<OpeningHoursDto>('PUT', `/shops/${shopId}/opening-hours`, hours),
      setOverride: (shopId: string, override: OpeningOverrideRequest) =>
        request<OpeningHoursDto>('PUT', `/shops/${shopId}/opening-hours/overrides`, override),
      removeOverride: (shopId: string, date: string) =>
        request<OpeningHoursDto>('DELETE', `/shops/${shopId}/opening-hours/overrides/${date}`),
    },

    forms: {
      list: () => request<FormDto[]>('GET', '/forms'),
      create: (form: FormRequest) => request<FormDto>('POST', '/forms', form),
      update: (id: string, form: FormRequest) => request<FormDto>('PUT', `/forms/${id}`, form),
      remove: (id: string) => request<void>('DELETE', `/forms/${id}`),
      send: (id: string, body: SendFormRequest) =>
        request<FormAssignmentDto>('POST', `/forms/${id}/send`, body),
      sent: () => request<FormAssignmentDto[]>('GET', '/forms/assignments'),
      responses: (assignmentId: string) =>
        request<FormResponsesDto>('GET', `/forms/assignments/${assignmentId}/responses`),
      export: (assignmentId: string) =>
        request<{ fileName: string; csv: string }>('GET', `/forms/assignments/${assignmentId}/export`),
      close: (assignmentId: string) =>
        request<FormAssignmentDto>('POST', `/forms/assignments/${assignmentId}/close`),
      cancel: (assignmentId: string) => request<void>('DELETE', `/forms/assignments/${assignmentId}`),
      mine: () => request<MyFormDto[]>('GET', '/forms/mine'),
      get: (responseId: string) => request<MyFormDto>('GET', `/forms/responses/${responseId}`),
      answer: (responseId: string, answers: Record<string, unknown>) =>
        request<MyFormDto>('PUT', `/forms/responses/${responseId}`, { answers }),
    },

    /** People and businesses from a spreadsheet. dryRun (the default) only says what would happen. */
    importPeople: (body: ImportPeopleRequest) => request<ImportResultDto>('POST', '/import/people', body),

    /** What needs an admin's attention across their shops. */
    /** What needs attention; `shopId` narrows it to one shop. */
    dashboard: (shopId?: string) =>
      request<DashboardDto>('GET', `/dashboard${shopId ? `?shopId=${shopId}` : ''}`),

    tasks: {
      list: () => request<TaskDto[]>('GET', '/tasks'),
      create: (task: TaskRequest) => request<TaskDto>('POST', '/tasks', task),
      update: (id: string, task: UpdateTaskRequest) => request<TaskDto>('PUT', `/tasks/${id}`, task),
      remove: (id: string) => request<void>('DELETE', `/tasks/${id}`),
      progress: (id: string) => request<TaskProgressDto>('GET', `/tasks/${id}/progress`),
      mine: () => request<MyTaskDto[]>('GET', '/tasks/mine'),
      /** Tick or untick a step, or the whole task with itemId null. */
      check: (assignmentId: string, itemId: string | null, done: boolean) =>
        request<MyTaskDto>('POST', `/tasks/assigned/${assignmentId}/check`, { itemId, done }),
    },

    files: {
      /**
       * Uploads one file for a message. Build the form with the file last, after any `width` and
       * `height` fields. On the phone the file part is `{ uri, name, type }`.
       */
      upload: (form: FormData) => request<AttachmentDto>('POST', '/files', form),
      /** Takes back an upload that hasn't been sent. */
      remove: (id: string) => request<void>('DELETE', `/files/${id}`),
      /** The full address of a file link from the API. */
      url: (path: string) => `${baseUrl}${path}`,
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
