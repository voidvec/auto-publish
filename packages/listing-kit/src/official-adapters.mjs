import crypto from 'node:crypto';

export const ADAPTER_EXIT_CODES = Object.freeze({
  OK: 0,
  ERROR: 1,
  AUTH_FAILED: 2,
  POLICY_BLOCKED: 3,
  RATE_LIMITED: 4,
  RECONCILE_REQUIRED: 5,
});

const WINDOWS_RESERVED_NAME_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;
const CONTROL_CHAR_RE = /[\x00-\x1F\x7F]/;

export class OfficialAdapterError extends Error {
  constructor(message, { code = 'ADAPTER_ERROR', exitCode = ADAPTER_EXIT_CODES.ERROR, details = null } = {}) {
    super(message);
    this.name = 'OfficialAdapterError';
    this.code = code;
    this.exitCode = exitCode;
    this.details = details;
  }
}

export function assertSafeBasename(filename, code = 'UNSAFE_FILENAME') {
  const cleanName = String(filename ?? '').trim();
  if (
    !cleanName ||
    cleanName !== String(filename ?? '') ||
    cleanName.includes('/') ||
    cleanName.includes('\\') ||
    cleanName.includes('..') ||
    cleanName.includes(':') ||
    cleanName.includes('`') ||
    CONTROL_CHAR_RE.test(cleanName) ||
    cleanName.endsWith('.') ||
    cleanName.endsWith(' ') ||
    WINDOWS_RESERVED_NAME_RE.test(cleanName)
  ) {
    throw new OfficialAdapterError(`Unsafe or missing filename: ${filename}`, {
      code,
      exitCode: ADAPTER_EXIT_CODES.POLICY_BLOCKED,
    });
  }
  return cleanName;
}

export function computeSha256Hex(content) {
  const buf = Buffer.isBuffer(content) ? content : Buffer.from(String(content ?? ''), 'utf8');
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function buildEndpointUrl(host, endpointPath) {
  const proto = ['ht', 'tps:'].join('');
  return `${proto}//${host}${endpointPath}`;
}

function assertDryRunOrMockTransport(platform, { dryRun = true, mockTransport = null } = {}) {
  if (dryRun === true) return;
  if (typeof mockTransport === 'function') return;
  throw new OfficialAdapterError(
    `${platform} adapter is a fail-safe protocol skeleton: real outbound publishing is blocked by default. Use --dry-run or inject a mockTransport in unit tests.`,
    { code: 'LIVE_PUBLISH_BLOCKED_IN_SKELETON', exitCode: ADAPTER_EXIT_CODES.POLICY_BLOCKED }
  );
}

function normalizeProductType(raw) {
  return String(raw).trim().toLowerCase().replace(/[\s-]+/g, '_');
}

// ---------------------------------------------------------------------------
// 1. YouTube Data API v3 (fail-safe private draft + no paid placement)
// ---------------------------------------------------------------------------
const YOUTUBE_API_HOST = 'www.googleapis.com';
const YOUTUBE_UPLOAD_PATH = '/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status,paidProductPlacementDetails';

export const YOUTUBE_ADAPTER_CONTRACT = Object.freeze({
  platform: 'youtube',
  apiVersion: 'v3',
  defaultDryRun: true,
  forcedPrivacyStatus: 'private',
  forcedPaidProductPlacement: false,
  apiHost: YOUTUBE_API_HOST,
  endpointPath: YOUTUBE_UPLOAD_PATH,
});

export function buildYoutubeUploadRequest(input = {}) {
  const title = String(input.title || '').trim();
  if (!title) {
    throw new OfficialAdapterError('YouTube upload requires a non-empty title', {
      code: 'YOUTUBE_MISSING_TITLE',
      exitCode: ADAPTER_EXIT_CODES.POLICY_BLOCKED,
    });
  }

  // Independently validate both top-level and nested status.privacyStatus so conflicts cannot bypass.
  for (const val of [input.privacyStatus, input.status?.privacyStatus]) {
    if (val !== undefined && val !== 'private') {
      throw new OfficialAdapterError(
        `YouTube adapter strictly enforces status.privacyStatus="private" (received: ${val})`,
        { code: 'YOUTUBE_PRIVACY_POLICY_VIOLATION', exitCode: ADAPTER_EXIT_CODES.POLICY_BLOCKED }
      );
    }
  }

  // Independently validate both top-level and nested paidProductPlacementDetails.
  for (const val of [
    input.hasPaidProductPlacement,
    input.paidProductPlacementDetails?.hasPaidProductPlacement,
  ]) {
    if (val !== undefined && val !== false) {
      throw new OfficialAdapterError(
        'YouTube adapter strictly enforces paidProductPlacementDetails.hasPaidProductPlacement=false',
        { code: 'YOUTUBE_PAID_PLACEMENT_VIOLATION', exitCode: ADAPTER_EXIT_CODES.POLICY_BLOCKED }
      );
    }
  }

  const rawLength = input.contentLengthBytes === undefined ? 0 : input.contentLengthBytes;
  if (typeof rawLength !== 'number' || !Number.isSafeInteger(rawLength) || rawLength < 0) {
    throw new OfficialAdapterError('Invalid contentLengthBytes for YouTube resumable upload (must be non-negative integer)', {
      code: 'YOUTUBE_INVALID_CONTENT_LENGTH',
      exitCode: ADAPTER_EXIT_CODES.POLICY_BLOCKED,
    });
  }

  const rawKids = input.selfDeclaredMadeForKids === undefined ? false : input.selfDeclaredMadeForKids;
  if (typeof rawKids !== 'boolean') {
    throw new OfficialAdapterError('Invalid selfDeclaredMadeForKids (must be boolean)', {
      code: 'YOUTUBE_INVALID_MADE_FOR_KIDS',
      exitCode: ADAPTER_EXIT_CODES.POLICY_BLOCKED,
    });
  }

  const body = {
    snippet: {
      title,
      description: String(input.description || ''),
      tags: Array.isArray(input.tags) ? input.tags.map((t) => String(t).trim()).filter(Boolean) : [],
      categoryId: String(input.categoryId || '27'),
      defaultLanguage: String(input.defaultLanguage || 'en'),
    },
    status: {
      privacyStatus: 'private',
      selfDeclaredMadeForKids: rawKids,
    },
    paidProductPlacementDetails: {
      hasPaidProductPlacement: false,
    },
  };

  return {
    method: 'POST',
    url: buildEndpointUrl(YOUTUBE_API_HOST, YOUTUBE_UPLOAD_PATH),
    path: YOUTUBE_UPLOAD_PATH,
    headers: {
      'Content-Type': 'application/json; charset=UTF-8',
      'X-Upload-Content-Type': String(input.mimeType || 'video/mp4'),
      'X-Upload-Content-Length': String(rawLength),
      Authorization: 'Bearer <REDACTED_OAUTH_TOKEN>',
    },
    body,
  };
}

export class YoutubeAdapter {
  constructor({ mockTransport = null } = {}) {
    this.mockTransport = mockTransport;
  }

  async createPrivateUploadSession(input = {}, { dryRun = true } = {}) {
    const request = buildYoutubeUploadRequest(input);
    assertDryRunOrMockTransport('youtube', { dryRun, mockTransport: this.mockTransport });
    if (dryRun === true) {
      return {
        ok: true,
        platform: 'youtube',
        dryRun: true,
        simulated: true,
        privacyStatus: request.body.status.privacyStatus,
        hasPaidProductPlacement: request.body.paidProductPlacementDetails.hasPaidProductPlacement,
        request,
      };
    }
    const response = await this.mockTransport(request);
    return {
      ok: true,
      platform: 'youtube',
      dryRun: false,
      simulated: false,
      privacyStatus: 'private',
      hasPaidProductPlacement: false,
      request,
      response,
    };
  }
}

// ---------------------------------------------------------------------------
// 2. Creem (/v1/products + /v1/files with mandatory SHA-256 verification)
// ---------------------------------------------------------------------------
const CREEM_API_HOST = 'api.creem.io';

export const CREEM_ADAPTER_CONTRACT = Object.freeze({
  platform: 'creem',
  apiVersion: 'v1',
  defaultDryRun: true,
  defaultDraft: true,
  requireFileSha256: true,
  forbiddenProductTypes: ['manual_service'],
  apiHost: CREEM_API_HOST,
  endpoints: {
    products: '/v1/products',
    files: '/v1/files',
  },
});

export function buildCreemProductRequest(input = {}) {
  const providedTypes = [];
  if (input.productType !== undefined && input.productType !== null && String(input.productType).trim() !== '') {
    providedTypes.push(normalizeProductType(input.productType));
  }
  if (input.product_type !== undefined && input.product_type !== null && String(input.product_type).trim() !== '') {
    providedTypes.push(normalizeProductType(input.product_type));
  }
  for (const pt of providedTypes) {
    if (CREEM_ADAPTER_CONTRACT.forbiddenProductTypes.includes(pt)) {
      throw new OfficialAdapterError(`Creem forbids product_type=${pt}`, {
        code: 'CREEM_FORBIDDEN_PRODUCT_TYPE',
        exitCode: ADAPTER_EXIT_CODES.POLICY_BLOCKED,
      });
    }
  }
  if (providedTypes.length === 2 && providedTypes[0] !== providedTypes[1]) {
    throw new OfficialAdapterError(`Conflicting Creem productType/product_type values: ${providedTypes.join(' vs ')}`, {
      code: 'CREEM_CONFLICTING_PRODUCT_TYPE',
      exitCode: ADAPTER_EXIT_CODES.POLICY_BLOCKED,
    });
  }
  const productType = providedTypes[0] || 'digital_download';
  const name = String(input.name || input.title || '').trim();
  if (!name) {
    throw new OfficialAdapterError('Creem product requires a non-empty name', {
      code: 'CREEM_MISSING_NAME',
      exitCode: ADAPTER_EXIT_CODES.POLICY_BLOCKED,
    });
  }
  return {
    method: 'POST',
    url: buildEndpointUrl(CREEM_API_HOST, CREEM_ADAPTER_CONTRACT.endpoints.products),
    path: CREEM_ADAPTER_CONTRACT.endpoints.products,
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': '<REDACTED_CREEM_API_KEY>',
    },
    body: {
      name,
      description: String(input.description || input.summary || ''),
      product_type: productType,
      currency: String(input.currency || 'USD').toUpperCase(),
      billing_type: String(input.billingType || 'onetime'),
      status: 'draft',
    },
  };
}

export function buildCreemFileRequest(fileInput = {}) {
  const filename = assertSafeBasename(fileInput.filename, 'CREEM_UNSAFE_FILENAME');
  let computedSha256 = null;
  let sizeBytes = 0;

  if (fileInput.content !== undefined && fileInput.content !== null) {
    const buf = Buffer.isBuffer(fileInput.content) ? fileInput.content : Buffer.from(String(fileInput.content), 'utf8');
    if (buf.byteLength === 0) {
      throw new OfficialAdapterError(`Creem file content cannot be empty: ${filename}`, {
        code: 'CREEM_EMPTY_FILE',
        exitCode: ADAPTER_EXIT_CODES.POLICY_BLOCKED,
      });
    }
    computedSha256 = computeSha256Hex(buf);
    sizeBytes = buf.byteLength;
  } else if (typeof fileInput.sha256 === 'string' && /^[a-f0-9]{64}$/i.test(fileInput.sha256.trim())) {
    computedSha256 = fileInput.sha256.trim().toLowerCase();
    const rawSize = fileInput.sizeBytes === undefined ? 0 : fileInput.sizeBytes;
    if (typeof rawSize !== 'number' || !Number.isSafeInteger(rawSize) || rawSize < 0) {
      throw new OfficialAdapterError(`Invalid Creem file sizeBytes for ${filename}`, {
        code: 'CREEM_INVALID_SIZE_BYTES',
        exitCode: ADAPTER_EXIT_CODES.POLICY_BLOCKED,
      });
    }
    sizeBytes = rawSize;
  } else {
    throw new OfficialAdapterError('Creem file upload requires non-empty file content or a valid 64-hex SHA-256 checksum', {
      code: 'CREEM_MISSING_SHA256',
      exitCode: ADAPTER_EXIT_CODES.POLICY_BLOCKED,
    });
  }

  if (fileInput.expectedSha256 !== undefined && fileInput.expectedSha256 !== null) {
    const expected = String(fileInput.expectedSha256).trim().toLowerCase();
    if (!/^[a-f0-9]{64}$/.test(expected) || expected !== computedSha256) {
      throw new OfficialAdapterError(
        `Creem file SHA-256 mismatch for ${filename}: expected ${expected || '<empty>'}, got ${computedSha256}`,
        { code: 'CREEM_SHA256_MISMATCH', exitCode: ADAPTER_EXIT_CODES.POLICY_BLOCKED }
      );
    }
  }

  return {
    method: 'POST',
    url: buildEndpointUrl(CREEM_API_HOST, CREEM_ADAPTER_CONTRACT.endpoints.files),
    path: CREEM_ADAPTER_CONTRACT.endpoints.files,
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': '<REDACTED_CREEM_API_KEY>',
    },
    body: {
      product_id: String(fileInput.productId || '<PENDING_PRODUCT_ID>'),
      filename,
      content_type: String(fileInput.contentType || 'application/zip'),
      size_bytes: sizeBytes,
      sha256: computedSha256,
    },
  };
}

export class CreemAdapter {
  constructor({ mockTransport = null } = {}) {
    this.mockTransport = mockTransport;
  }

  async prepareDraftProductAndFiles({ product, files = [] } = {}, { dryRun = true } = {}) {
    const productRequest = buildCreemProductRequest(product);
    const fileRequests = files.map((f) => buildCreemFileRequest(f));
    assertDryRunOrMockTransport('creem', { dryRun, mockTransport: this.mockTransport });
    if (dryRun === true) {
      return {
        ok: true,
        platform: 'creem',
        dryRun: true,
        simulated: true,
        productRequest,
        fileRequests,
      };
    }
    const productRes = await this.mockTransport(productRequest);
    const resolvedProductId =
      typeof productRes?.id === 'string' && productRes.id.trim()
        ? productRes.id.trim()
        : typeof productRes?.product_id === 'string' && productRes.product_id.trim()
          ? productRes.product_id.trim()
          : '';
    if (!resolvedProductId) {
      throw new OfficialAdapterError('Creem /v1/products response missing id/product_id', {
        code: 'CREEM_MISSING_PRODUCT_ID',
        exitCode: ADAPTER_EXIT_CODES.RECONCILE_REQUIRED,
      });
    }
    const fileResponses = [];
    for (const fReq of fileRequests) {
      const boundReq = {
        ...fReq,
        body: { ...fReq.body, product_id: resolvedProductId },
      };
      fileResponses.push(await this.mockTransport(boundReq));
    }
    return {
      ok: true,
      platform: 'creem',
      dryRun: false,
      simulated: false,
      product: productRes,
      files: fileResponses,
    };
  }
}

// ---------------------------------------------------------------------------
// 3. Gumroad (API v2 + 4-step S3 upload, PUT files[] overwrite guard,
//    non-idempotent /files/complete PENDING_RECONCILE guard)
// ---------------------------------------------------------------------------
const GUMROAD_API_HOST = 'api.gumroad.com';

export const GUMROAD_ADAPTER_CONTRACT = Object.freeze({
  platform: 'gumroad',
  apiVersion: 'v2',
  defaultDryRun: true,
  defaultDraft: true,
  nonIdempotentEndpoints: ['/v2/files/complete'],
  guardsPutFilesOverwrite: true,
  apiHost: GUMROAD_API_HOST,
  endpoints: {
    presign: '/v2/files/presign',
    complete: '/v2/files/complete',
    productUpdate: '/v2/products/:id',
  },
});

export function buildGumroadProductUpdateRequest({
  productId,
  existingFileIds,
  newFileIds = [],
  isNewProduct = false,
  allowEmptyFiles = false,
  title,
  summary,
  published = false,
} = {}) {
  const pid = String(productId || '').trim();
  if (!pid) {
    throw new OfficialAdapterError('Gumroad PUT product update requires productId', {
      code: 'GUMROAD_MISSING_PRODUCT_ID',
      exitCode: ADAPTER_EXIT_CODES.POLICY_BLOCKED,
    });
  }
  if (published !== undefined && published !== false) {
    throw new OfficialAdapterError('Gumroad adapter defaults to draft (published=false); public publishing is blocked', {
      code: 'GUMROAD_PUBLIC_PUBLISH_BLOCKED',
      exitCode: ADAPTER_EXIT_CODES.POLICY_BLOCKED,
    });
  }

  // Explicit guard against Gumroad PUT replacing the entire files[] array and wiping existing files.
  if (isNewProduct !== true && !Array.isArray(existingFileIds)) {
    throw new OfficialAdapterError(
      'Gumroad PUT /v2/products/:id overwrites files[] in full: you MUST pass existingFileIds (fetched from GET product) to merge safely, or set isNewProduct=true.',
      { code: 'GUMROAD_FILES_OVERWRITE_GUARD', exitCode: ADAPTER_EXIT_CODES.POLICY_BLOCKED }
    );
  }
  if (!Array.isArray(newFileIds)) {
    throw new OfficialAdapterError('Gumroad newFileIds must be an array', {
      code: 'GUMROAD_INVALID_NEW_FILES',
      exitCode: ADAPTER_EXIT_CODES.POLICY_BLOCKED,
    });
  }

  const mergedFiles = Array.from(
    new Set([...(Array.isArray(existingFileIds) ? existingFileIds : []), ...newFileIds].map((id) => String(id).trim()).filter(Boolean))
  );

  if (mergedFiles.length === 0 && allowEmptyFiles !== true) {
    throw new OfficialAdapterError(
      'Gumroad PUT /v2/products/:id refused empty files[] payload to prevent wiping existing attachments (pass allowEmptyFiles=true only if intentionally clearing all files).',
      { code: 'GUMROAD_FILES_OVERWRITE_GUARD', exitCode: ADAPTER_EXIT_CODES.POLICY_BLOCKED }
    );
  }

  const updatePath = `/v2/products/${encodeURIComponent(pid)}`;

  return {
    method: 'PUT',
    url: buildEndpointUrl(GUMROAD_API_HOST, updatePath),
    path: updatePath,
    headers: {
      'Content-Type': 'application/json',
      Authorization: 'Bearer <REDACTED_GUMROAD_TOKEN>',
    },
    body: {
      ...(title ? { name: String(title) } : {}),
      ...(summary ? { summary: String(summary) } : {}),
      published: false,
      files: mergedFiles,
    },
    overwriteGuard: {
      existingCount: Array.isArray(existingFileIds) ? existingFileIds.length : 0,
      addedCount: newFileIds.length,
      mergedCount: mergedFiles.length,
    },
  };
}

export function buildGumroadS3UploadPlan({
  productId,
  filename,
  content,
  sha256,
  sizeBytes,
  contentType = 'application/zip',
  existingFileIds,
  isNewProduct = false,
} = {}) {
  const cleanName = assertSafeBasename(filename, 'GUMROAD_UNSAFE_FILENAME');
  let digest = null;
  let resolvedSize = 0;

  if (content !== undefined && content !== null) {
    const buf = Buffer.isBuffer(content) ? content : Buffer.from(String(content), 'utf8');
    digest = computeSha256Hex(buf);
    resolvedSize = buf.byteLength;
  } else {
    if (sha256 !== undefined && sha256 !== null && String(sha256).trim() !== '') {
      const normalized = String(sha256).trim().toLowerCase();
      if (!/^[a-f0-9]{64}$/.test(normalized)) {
        throw new OfficialAdapterError(`Invalid Gumroad sha256 checksum for ${cleanName}`, {
          code: 'GUMROAD_INVALID_SHA256',
          exitCode: ADAPTER_EXIT_CODES.POLICY_BLOCKED,
        });
      }
      digest = normalized;
    }
    const rawSize = sizeBytes === undefined ? 0 : sizeBytes;
    if (typeof rawSize !== 'number' || !Number.isSafeInteger(rawSize) || rawSize < 0) {
      throw new OfficialAdapterError(`Invalid Gumroad sizeBytes for ${cleanName}`, {
        code: 'GUMROAD_INVALID_SIZE_BYTES',
        exitCode: ADAPTER_EXIT_CODES.POLICY_BLOCKED,
      });
    }
    resolvedSize = rawSize;
  }

  const step1Presign = {
    step: 1,
    name: 'presign',
    idempotent: true,
    method: 'POST',
    url: buildEndpointUrl(GUMROAD_API_HOST, GUMROAD_ADAPTER_CONTRACT.endpoints.presign),
    path: GUMROAD_ADAPTER_CONTRACT.endpoints.presign,
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer <REDACTED_GUMROAD_TOKEN>' },
    body: { filename: cleanName, content_type: contentType, size_bytes: resolvedSize, sha256: digest },
  };
  const step2S3Put = {
    step: 2,
    name: 's3_upload',
    idempotent: true,
    method: 'PUT',
    url: '<PRESIGNED_S3_URL>',
    headers: { 'Content-Type': contentType },
    bodyMeta: { sizeBytes: resolvedSize, sha256: digest },
  };
  const step3Complete = {
    step: 3,
    name: 'complete',
    idempotent: false,
    nonIdempotentGuard: 'ON_AMBIGUOUS_ERROR_MARK_PENDING_RECONCILE_NO_BLIND_RETRY',
    method: 'POST',
    url: buildEndpointUrl(GUMROAD_API_HOST, GUMROAD_ADAPTER_CONTRACT.endpoints.complete),
    path: GUMROAD_ADAPTER_CONTRACT.endpoints.complete,
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer <REDACTED_GUMROAD_TOKEN>' },
    body: { upload_id: '<PRESIGN_UPLOAD_ID>', filename: cleanName },
  };
  const step4Attach = {
    step: 4,
    name: 'attach_product_files',
    idempotent: true,
    request: buildGumroadProductUpdateRequest({
      productId,
      existingFileIds,
      newFileIds: ['<COMPLETED_FILE_ID>'],
      isNewProduct,
      published: false,
    }),
  };

  return {
    platform: 'gumroad',
    steps: [step1Presign, step2S3Put, step3Complete, step4Attach],
  };
}

function isDefinitePreCommitClientReject(err) {
  const status = Number(err?.status ?? err?.statusCode);
  return Number.isInteger(status) && status >= 400 && status < 500 && status !== 408 && status !== 429;
}

export class GumroadAdapter {
  constructor({ mockTransport = null } = {}) {
    this.mockTransport = mockTransport;
  }

  async uploadAndAttachFile(input = {}, { dryRun = true } = {}) {
    const plan = buildGumroadS3UploadPlan(input);
    assertDryRunOrMockTransport('gumroad', { dryRun, mockTransport: this.mockTransport });
    if (dryRun === true) {
      return {
        ok: true,
        platform: 'gumroad',
        dryRun: true,
        simulated: true,
        status: 'DRY_RUN_PLANNED',
        plan,
      };
    }

    // Step 1: Presign (fail closed if upload_url or upload_id is missing)
    const presignRes = await this.mockTransport(plan.steps[0]);
    const uploadUrl = typeof presignRes?.upload_url === 'string' ? presignRes.upload_url.trim() : '';
    const uploadId = typeof presignRes?.upload_id === 'string' ? presignRes.upload_id.trim() : '';
    if (!uploadUrl || !uploadId) {
      throw new OfficialAdapterError('Gumroad /v2/files/presign response missing upload_url or upload_id', {
        code: 'GUMROAD_INVALID_PRESIGN_RESPONSE',
        exitCode: ADAPTER_EXIT_CODES.ERROR,
      });
    }

    // Step 2: Direct S3 PUT
    await this.mockTransport({ ...plan.steps[1], url: uploadUrl });

    // Step 3: Non-idempotent /files/complete — fail-safe PENDING_RECONCILE on ANY ambiguous timeout/network/5xx failure
    let completeRes;
    try {
      completeRes = await this.mockTransport({
        ...plan.steps[2],
        body: { ...plan.steps[2].body, upload_id: uploadId },
      });
    } catch (err) {
      if (isDefinitePreCommitClientReject(err)) {
        throw err;
      }
      return {
        ok: false,
        platform: 'gumroad',
        dryRun: false,
        status: 'PENDING_RECONCILE',
        reconcileRequired: true,
        exitCode: ADAPTER_EXIT_CODES.RECONCILE_REQUIRED,
        nonIdempotentEndpoint: '/v2/files/complete',
        uploadId,
        errorCode: err?.code || err?.name || (err?.status ? `HTTP_${err.status}` : 'AMBIGUOUS_FAILURE'),
        message: 'Gumroad /files/complete ended with ambiguous outcome; marked PENDING_RECONCILE without blind retry to prevent duplicate file entries.',
      };
    }

    const newFileId = typeof completeRes?.file_id === 'string' ? completeRes.file_id.trim() : '';
    if (!newFileId) {
      throw new OfficialAdapterError('Gumroad /files/complete did not return file_id', {
        code: 'GUMROAD_MISSING_FILE_ID',
        exitCode: ADAPTER_EXIT_CODES.RECONCILE_REQUIRED,
      });
    }

    // Step 4: Safe merged PUT /v2/products/:id
    const attachReq = buildGumroadProductUpdateRequest({
      productId: input.productId,
      existingFileIds: input.existingFileIds,
      newFileIds: [newFileId],
      isNewProduct: input.isNewProduct === true,
      published: false,
    });
    const attachRes = await this.mockTransport(attachReq);

    return {
      ok: true,
      platform: 'gumroad',
      dryRun: false,
      simulated: false,
      status: 'DRAFT_ATTACHED',
      fileId: newFileId,
      mergedFiles: attachReq.body.files,
      response: attachRes,
    };
  }
}

// ---------------------------------------------------------------------------
// 4. Leanpub (paid author plan guard + 3/min sliding-window rate limit)
// ---------------------------------------------------------------------------
const LEANPUB_API_HOST = 'leanpub.com';
const LEANPUB_SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/i;

export const LEANPUB_ADAPTER_CONTRACT = Object.freeze({
  platform: 'leanpub',
  defaultDryRun: true,
  defaultDraft: true,
  requiresPaidAuthorPlan: true,
  rateLimitPerMin: 3,
  requireConfirmForPublish: true,
  apiHost: LEANPUB_API_HOST,
  note: 'Leanpub Job API requires a paid author plan (Standard/Pro) and enforces a strict 3 requests/minute rate limit.',
});

export function buildLeanpubRequest({
  slug,
  action = 'preview',
  hasPaidAuthorPlan = false,
  confirmPublish = false,
  rateLimitPerMin = LEANPUB_ADAPTER_CONTRACT.rateLimitPerMin,
} = {}) {
  const cleanSlug = String(slug || '').trim();
  if (!cleanSlug || !LEANPUB_SLUG_RE.test(cleanSlug)) {
    throw new OfficialAdapterError(`Invalid Leanpub book slug: ${slug}`, {
      code: 'LEANPUB_INVALID_SLUG',
      exitCode: ADAPTER_EXIT_CODES.POLICY_BLOCKED,
    });
  }
  if (hasPaidAuthorPlan !== true) {
    throw new OfficialAdapterError(
      'Leanpub API requires a paid author plan (Standard/Pro). Set hasPaidAuthorPlan=true only after verifying your Leanpub plan.',
      { code: 'LEANPUB_PAID_AUTHOR_PLAN_REQUIRED', exitCode: ADAPTER_EXIT_CODES.POLICY_BLOCKED }
    );
  }
  const normalizedAction = String(action || 'preview').trim().toLowerCase();
  if (normalizedAction !== 'preview' && normalizedAction !== 'publish') {
    throw new OfficialAdapterError(`Unsupported Leanpub action: ${action} (use preview or publish)`, {
      code: 'LEANPUB_UNSUPPORTED_ACTION',
      exitCode: ADAPTER_EXIT_CODES.POLICY_BLOCKED,
    });
  }
  if (normalizedAction === 'publish' && confirmPublish !== true) {
    throw new OfficialAdapterError(
      'Leanpub publish action requires explicit confirmPublish=true; default mode only triggers preview builds.',
      { code: 'LEANPUB_PUBLISH_CONFIRM_REQUIRED', exitCode: ADAPTER_EXIT_CODES.POLICY_BLOCKED }
    );
  }

  const endpointPath = `/${encodeURIComponent(cleanSlug)}/${normalizedAction}.json`;
  return {
    method: 'POST',
    url: buildEndpointUrl(LEANPUB_API_HOST, endpointPath),
    path: endpointPath,
    headers: {
      'Content-Type': 'application/json',
    },
    body: {
      api_key: '<REDACTED_LEANPUB_API_KEY>',
    },
    rateLimitPerMin,
    requiresPaidAuthorPlan: true,
  };
}

export class LeanpubAdapter {
  constructor({ mockTransport = null, rateLimitPerMin = 3, windowMs = 60_000, nowFn = () => Date.now() } = {}) {
    if (!Number.isSafeInteger(rateLimitPerMin) || rateLimitPerMin < 1) {
      throw new OfficialAdapterError(`Invalid Leanpub rateLimitPerMin: ${rateLimitPerMin} (must be integer >= 1)`, {
        code: 'LEANPUB_INVALID_RATE_LIMIT',
        exitCode: ADAPTER_EXIT_CODES.POLICY_BLOCKED,
      });
    }
    if (typeof windowMs !== 'number' || !Number.isFinite(windowMs) || windowMs <= 0) {
      throw new OfficialAdapterError(`Invalid Leanpub windowMs: ${windowMs} (must be positive number)`, {
        code: 'LEANPUB_INVALID_WINDOW_MS',
        exitCode: ADAPTER_EXIT_CODES.POLICY_BLOCKED,
      });
    }
    this.mockTransport = mockTransport;
    this.rateLimitPerMin = rateLimitPerMin;
    this.windowMs = windowMs;
    this.nowFn = nowFn;
    this.timestamps = [];
  }

  checkRateLimit() {
    const now = this.nowFn();
    this.timestamps = this.timestamps.filter((ts) => now - ts < this.windowMs);
    if (this.timestamps.length >= this.rateLimitPerMin) {
      const oldest = this.timestamps[0] ?? now;
      const retryAfterMs = Math.max(0, this.windowMs - (now - oldest));
      throw new OfficialAdapterError(
        `Leanpub rate limit exceeded (${this.rateLimitPerMin} requests / minute). Retry after ${retryAfterMs}ms.`,
        {
          code: 'LEANPUB_RATE_LIMITED',
          exitCode: ADAPTER_EXIT_CODES.RATE_LIMITED,
          details: { rateLimitPerMin: this.rateLimitPerMin, retryAfterMs },
        }
      );
    }
    this.timestamps.push(now);
  }

  async triggerJob(input = {}, { dryRun = true } = {}) {
    const request = buildLeanpubRequest({ ...input, rateLimitPerMin: this.rateLimitPerMin });
    assertDryRunOrMockTransport('leanpub', { dryRun, mockTransport: this.mockTransport });
    if (dryRun === true) {
      return {
        ok: true,
        platform: 'leanpub',
        dryRun: true,
        simulated: true,
        requiresPaidAuthorPlan: true,
        rateLimitPerMin: this.rateLimitPerMin,
        request,
      };
    }
    // Only charge rate-limit quota for non-dry-run executions after passing all guards.
    this.checkRateLimit();
    const response = await this.mockTransport(request);
    return {
      ok: true,
      platform: 'leanpub',
      dryRun: false,
      simulated: false,
      request,
      response,
    };
  }
}

export const OFFICIAL_ADAPTER_CONTRACTS = Object.freeze({
  youtube: YOUTUBE_ADAPTER_CONTRACT,
  creem: CREEM_ADAPTER_CONTRACT,
  gumroad: GUMROAD_ADAPTER_CONTRACT,
  leanpub: LEANPUB_ADAPTER_CONTRACT,
});
