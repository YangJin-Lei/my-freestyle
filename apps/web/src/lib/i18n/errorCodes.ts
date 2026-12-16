import type { ErrorTranslateInput, ErrorTranslateInputObject, Locale } from "./types";

interface ErrorMessagePair {
  readonly "zh-CN": string;
  readonly "en-US": string;
}

export const ERROR_CODE_MESSAGES = {
  preview_scene_preset_not_found: {
    "zh-CN": "未找到所选场景预设，请重新选择可用场景后再试。",
    "en-US": "Selected scene preset was not found. Please pick an available scene and try again.",
  },
  reference_limit_exceeded: {
    "zh-CN":
      "参考图数量超出当前模型上限（最多 {max} 张，当前 {actual} 张），请减少参考图或切换模型。",
    "en-US":
      "Reference images exceed the current model limit (max {max}, got {actual}). Remove extra references or switch models.",
  },
  reference_limit_exceeded_generic: {
    "zh-CN": "参考图数量超出当前模型上限，请减少参考图或切换支持更多参考图的模型。",
    "en-US": "Reference images exceed the model limit. Remove extra references or switch models.",
  },
  motion_job_not_found: {
    "zh-CN": "未找到对应的实况动图任务，可能已过期或被清理，请重新发起生成。",
    "en-US": "Motion job was not found or has expired. Please start a new motion generation.",
  },
  motion_job_unavailable: {
    "zh-CN": "动图任务状态暂不可用，请稍后刷新重试。",
    "en-US": "Motion job status is temporarily unavailable. Please try again shortly.",
  },
  motion_job_interrupted: {
    "zh-CN": "动图任务在服务重启期间被中断，请重新发起生成。",
    "en-US": "Motion job was interrupted by a server restart. Please submit it again.",
  },
  motion_start_asset_not_found: {
    "zh-CN": "未找到动图首帧图片资产，请重新生成或选择一阶段锚点。",
    "en-US": "Start frame asset was not found. Please select or regenerate a Stage 1 anchor.",
  },
  motion_end_asset_not_found: {
    "zh-CN": "未找到动图尾帧图片资产，请重新选择尾帧或改为不指定。",
    "en-US": "End frame asset was not found. Please pick another end frame or leave it unset.",
  },
  motion_start_asset_not_image: {
    "zh-CN": "动图首帧必须是有效的图片格式。",
    "en-US": "Motion start frame must be a valid image asset.",
  },
  motion_end_asset_not_image: {
    "zh-CN": "动图尾帧必须是有效的图片格式。",
    "en-US": "Motion end frame must be a valid image asset.",
  },
  motion_mode_unsupported: {
    "zh-CN": "当前动图引擎不支持所选运动模式。",
    "en-US": "Selected motion mode is not supported by the current video engine.",
  },
  motion_end_asset_required: {
    "zh-CN": "首尾帧转身模式需要指定尾帧画面。",
    "en-US": "First-last frame turn mode requires an end frame asset.",
  },
  motion_end_asset_unexpected: {
    "zh-CN": "单图微动模式无需提供尾帧画面。",
    "en-US": "Single-image motion mode does not accept an end frame asset.",
  },
  motion_generation_failed: {
    "zh-CN": "实况动图生成失败，请调整动作提示或稍后重试。",
    "en-US": "Live motion generation failed. Please adjust your prompt or try again.",
  },
  motion_provider_rejected: {
    "zh-CN": "视频生成服务拒绝了本次请求，请检查参数或输入图片。",
    "en-US": "Video provider rejected the request. Please check your inputs and parameters.",
  },
  motion_provider_unavailable: {
    "zh-CN": "当前未配置或暂不可访问视频生成服务，请检查设置或稍后重试。",
    "en-US": "Video generation provider is unavailable or unconfigured. Check settings and retry.",
  },
  motion_provider_timeout: {
    "zh-CN": "视频生成请求超时，请稍后重试或缩短动图时长。",
    "en-US": "Video generation timed out. Please retry or choose a shorter duration.",
  },
  motion_provider_invalid_response: {
    "zh-CN": "视频生成服务返回了无效响应，请稍后重试。",
    "en-US": "Video provider returned an invalid response. Please try again later.",
  },
  motion_provider_failed: {
    "zh-CN": "视频生成引擎执行异常，请稍后重试。",
    "en-US": "Video generation engine failed to complete the job. Please try again.",
  },
  only_thought_images: {
    "zh-CN": "模型仅返回了中间推理草图而未输出最终成图，请稍后重试或调整提示描述。",
    "en-US":
      "The model returned only intermediate thought images without a final render. Please retry.",
  },
  no_image_parts: {
    "zh-CN": "模型未返回任何图像内容，请调整参考图或稍后重试。",
    "en-US": "The model returned no image parts. Please check your inputs and retry.",
  },
  empty_response: {
    "zh-CN": "生图模型返回为空，请稍后重试。",
    "en-US": "Image model returned an empty response. Please try again.",
  },
  safety_blocked: {
    "zh-CN": "本次生成触发了安全审核拦截，请更换清晰正常的参考图后重试。",
    "en-US": "Generation was blocked by safety filters. Please try different reference photos.",
  },
  recitation_blocked: {
    "zh-CN": "生成内容触发了版权/复刻保护策略，请调整参考素材后重试。",
    "en-US": "Generation was blocked by recitation policy. Please adjust the reference assets.",
  },
  rate_limit: {
    "zh-CN": "生图服务请求过于频繁（触发限流），请稍候几秒再试。",
    "en-US": "Rate limit reached on the image provider. Please wait a few seconds and retry.",
  },
  server_error: {
    "zh-CN": "上游生图服务暂时出现波动，请稍后重试。",
    "en-US": "Upstream image provider encountered a temporary server error. Please retry.",
  },
  auth_error: {
    "zh-CN": "生图服务鉴权失败，请前往「设置」检查 API Key 是否有效。",
    "en-US": "Provider authentication failed. Please verify your API key in Settings.",
  },
  bad_request: {
    "zh-CN": "生图请求参数有误，请检查尺寸、参考图或模型配置。",
    "en-US": "Invalid image generation request. Please check dimensions, references, or model.",
  },
  timeout: {
    "zh-CN": "生图请求超时，请检查网络连接或稍后重试。",
    "en-US": "Image generation request timed out. Check your connection and retry.",
  },
  transport_error: {
    "zh-CN": "与生图服务的网络传输中断，请检查代理或网络后重试。",
    "en-US": "Network transport error while contacting the image provider. Please retry.",
  },
  invalid_reference: {
    "zh-CN": "参考图格式或分辨率无效，请重新上传清晰的 PNG/JPEG 图片。",
    "en-US": "Invalid reference image format or data. Please upload a valid PNG or JPEG photo.",
  },
  image_generation_failed: {
    "zh-CN": "生图执行失败，请稍后重试。",
    "en-US": "Image generation failed. Please try again.",
  },
  image_generation_empty: {
    "zh-CN": "生图完成但未返回有效图像，请重试。",
    "en-US": "Image generation returned no valid output. Please retry.",
  },
  job_not_found: {
    "zh-CN": "未找到对应的异步生成任务。",
    "en-US": "Background generation job was not found.",
  },
  job_image_not_persisted: {
    "zh-CN": "生成的图片未能成功持久化保存，请重试。",
    "en-US": "Generated image could not be persisted. Please retry.",
  },
  job_result_missing: {
    "zh-CN": "生成任务已结束但缺少结果数据，请重试。",
    "en-US": "Generation job finished without result payload. Please retry.",
  },
  interrupted_by_restart: {
    "zh-CN": "任务因服务端重启而中断，请重新发起生成。",
    "en-US": "Task was interrupted by a server restart. Please run it again.",
  },
  preview_asset_not_found: {
    "zh-CN": "基准照或参考图资产不存在，请重新上传或从造型库恢复。",
    "en-US": "Subject or reference asset was not found. Please re-upload or restore a look.",
  },
  preview_purchase_not_found: {
    "zh-CN": "未找到对应的商品记录，请刷新页面后重试。",
    "en-US": "Associated purchase item was not found. Please refresh and try again.",
  },
  preview_calibration_height_missing: {
    "zh-CN": "缺少身高标定信息，请先在档案中填写身高。",
    "en-US": "Body height is required for proportion calibration. Please set it in your profile.",
  },
  preview_asset_store_missing: {
    "zh-CN": "服务端资产存储未初始化，请联系管理员或重启服务。",
    "en-US": "Asset store is not initialized on the server.",
  },
  preview_pose_requires_reference_images: {
    "zh-CN": "多姿势延展需要已锁定的一阶段试穿锚点图作为参考。",
    "en-US": "Pose derivation requires a locked Stage 1 anchor reference image.",
  },
  confirmation_required: {
    "zh-CN": "高费用操作需要有效的确认令牌，请重新确认后再发起生成。",
    "en-US": "A valid confirmation token is required. Please confirm again before running.",
  },
  confirmation_forbidden: {
    "zh-CN": "当前来源无权签发确认令牌，请通过本地工作台访问。",
    "en-US": "Confirmation token request is forbidden from this origin.",
  },
  confirmation_capability_required: {
    "zh-CN": "确认请求缺少能力标识，请刷新页面后重试。",
    "en-US": "Confirmation request is missing capability ID. Refresh and retry.",
  },
  confirmation_capability_invalid: {
    "zh-CN": "确认令牌对应的能力标识无效。",
    "en-US": "Confirmation token capability ID is invalid.",
  },
  confirmation_issue_failed: {
    "zh-CN": "确认令牌签发失败，请稍后重试。",
    "en-US": "Failed to issue confirmation token. Please try again.",
  },
  confirmations_unavailable: {
    "zh-CN": "确认服务暂不可用，请检查后端状态。",
    "en-US": "Confirmation service is currently unavailable.",
  },
  backend_unreachable: {
    "zh-CN": "后端服务未启动或暂不可达，请确认已运行 pnpm dev 启动前后端。",
    "en-US": "Backend service is unreachable. Ensure both server and web app are running.",
  },
  network_error: {
    "zh-CN": "网络连接失败，请检查本地服务与网络状态后重试。",
    "en-US": "Network request failed. Please check your connection and local server status.",
  },
  request_too_large: {
    "zh-CN": "请求或图片体积过大，请压缩后再试。",
    "en-US": "Request payload or image is too large. Please resize and try again.",
  },
  forbidden_host: {
    "zh-CN": "请求主机不在允许访问的白名单范围内。",
    "en-US": "Request host is forbidden by server security policy.",
  },
  forbidden_origin: {
    "zh-CN": "请求来源被拒绝，请使用同一本地地址访问。",
    "en-US": "Request origin is forbidden. Access the app from its configured local origin.",
  },
  assets_unavailable: {
    "zh-CN": "文件资产服务暂不可用，请检查后端服务状态。",
    "en-US": "Asset service is currently unavailable.",
  },
  asset_not_found: {
    "zh-CN": "请求的图片或视频资产不存在。",
    "en-US": "Requested asset was not found.",
  },
  asset_empty: {
    "zh-CN": "上传的文件内容为空，请重新选择有效图片。",
    "en-US": "Uploaded file is empty. Please choose a valid image.",
  },
  asset_too_large: {
    "zh-CN": "上传文件超过体积限制，请压缩后重试。",
    "en-US": "Uploaded file exceeds the size limit.",
  },
  asset_mime_invalid: {
    "zh-CN": "不支持的文件格式，请上传 PNG、JPEG 或 WebP 图片。",
    "en-US": "Unsupported file MIME type. Please upload PNG, JPEG, or WebP.",
  },
  asset_file_missing: {
    "zh-CN": "上传请求中缺少文件字段。",
    "en-US": "File field is missing from upload request.",
  },
  asset_body_invalid: {
    "zh-CN": "上传表单格式无效，请重试。",
    "en-US": "Invalid upload payload.",
  },
  asset_upload_failed: {
    "zh-CN": "图片上传失败，请稍后重试。",
    "en-US": "Asset upload failed. Please try again.",
  },
  capability_not_found: {
    "zh-CN": "请求的后端能力接口不存在，请确认服务端版本一致。",
    "en-US": "Requested capability endpoint was not found on the server.",
  },
  capability_failed: {
    "zh-CN": "服务能力执行失败，请检查输入或服务端日志。",
    "en-US": "Capability execution failed. Please check your inputs or server logs.",
  },
  llm_provider_unconfigured: {
    "zh-CN": "未配置大语言模型服务，请先在「设置」中完成配置。",
    "en-US": "LLM provider is unconfigured. Please configure it in Settings.",
  },
  provider_id_missing: {
    "zh-CN": "缺少服务提供商 ID。",
    "en-US": "Provider ID is missing.",
  },
  cloudflare_account_id_missing: {
    "zh-CN": "缺少 Cloudflare Account ID 配置。",
    "en-US": "Cloudflare Account ID is missing.",
  },
  provider_base_url_missing: {
    "zh-CN": "缺少服务商 Base URL 配置。",
    "en-US": "Provider Base URL is missing.",
  },
  internal_error: {
    "zh-CN": "服务端发生内部异常，请查看控制台或稍后重试。",
    "en-US": "Internal server error occurred. Please check logs or try again.",
  },
  not_found: {
    "zh-CN": "请求的接口或资源不存在。",
    "en-US": "Requested resource was not found.",
  },
} as const satisfies Record<string, ErrorMessagePair>;

export type KnownErrorCode = keyof typeof ERROR_CODE_MESSAGES;

export const KNOWN_ERROR_CODES = Object.keys(ERROR_CODE_MESSAGES) as readonly KnownErrorCode[];

const CODE_SCAN_PRIORITY: readonly KnownErrorCode[] = [
  "only_thought_images",
  "no_image_parts",
  "reference_limit_exceeded",
  "preview_scene_preset_not_found",
  "preview_asset_not_found",
  "preview_purchase_not_found",
  "preview_calibration_height_missing",
  "preview_asset_store_missing",
  "preview_pose_requires_reference_images",
  "motion_job_not_found",
  "motion_job_unavailable",
  "motion_job_interrupted",
  "motion_start_asset_not_found",
  "motion_end_asset_not_found",
  "motion_start_asset_not_image",
  "motion_end_asset_not_image",
  "motion_mode_unsupported",
  "motion_end_asset_required",
  "motion_end_asset_unexpected",
  "motion_generation_failed",
  "motion_provider_rejected",
  "motion_provider_unavailable",
  "motion_provider_timeout",
  "motion_provider_invalid_response",
  "motion_provider_failed",
  "confirmation_required",
  "confirmation_forbidden",
  "confirmation_capability_required",
  "confirmation_capability_invalid",
  "confirmation_issue_failed",
  "confirmations_unavailable",
  "backend_unreachable",
  "safety_blocked",
  "recitation_blocked",
  "empty_response",
  "rate_limit",
  "auth_error",
  "bad_request",
  "server_error",
  "timeout",
  "transport_error",
  "invalid_reference",
  "image_generation_failed",
  "image_generation_empty",
  "job_not_found",
  "job_image_not_persisted",
  "job_result_missing",
  "interrupted_by_restart",
  "request_too_large",
  "forbidden_host",
  "forbidden_origin",
  "assets_unavailable",
  "asset_not_found",
  "asset_empty",
  "asset_too_large",
  "asset_mime_invalid",
  "asset_file_missing",
  "asset_body_invalid",
  "asset_upload_failed",
  "capability_not_found",
  "capability_failed",
  "llm_provider_unconfigured",
  "provider_id_missing",
  "cloudflare_account_id_missing",
  "provider_base_url_missing",
  "internal_error",
  "not_found",
];

function isKnownErrorCode(value: string): value is KnownErrorCode {
  return Object.hasOwn(ERROR_CODE_MESSAGES, value);
}

function isNetworkPattern(text: string): boolean {
  const lower = text.toLowerCase();
  return (
    lower.includes("failed to fetch") ||
    lower.includes("networkerror") ||
    lower.includes("network error") ||
    lower.includes("econnrefused") ||
    lower.includes("err_connection_refused") ||
    lower.includes("fetch failed") ||
    lower.includes("load failed")
  );
}

function extractErrorDetails(input: ErrorTranslateInput): ErrorTranslateInputObject & {
  rawText?: string;
} {
  if (input === null || input === undefined) {
    return {};
  }
  if (typeof input === "string") {
    return { rawText: input.trim() };
  }
  if (input instanceof Error) {
    const maybeFields = input as Error & Partial<ErrorTranslateInputObject>;
    return {
      code: typeof maybeFields.code === "string" ? maybeFields.code : undefined,
      message: input.message,
      detail: typeof maybeFields.detail === "string" ? maybeFields.detail : undefined,
      status: typeof maybeFields.status === "number" ? maybeFields.status : undefined,
      maxReferences:
        typeof maybeFields.maxReferences === "number" ? maybeFields.maxReferences : undefined,
      actualReferences:
        typeof maybeFields.actualReferences === "number" ? maybeFields.actualReferences : undefined,
      rawText: input.message.trim(),
    };
  }
  if (typeof input === "object") {
    const obj = input as ErrorTranslateInputObject;
    return {
      ...obj,
      rawText: obj.message?.trim() || obj.detail?.trim() || obj.code?.trim(),
    };
  }
  return { rawText: String(input) };
}

function matchErrorCode(
  details: ErrorTranslateInputObject & { rawText?: string },
): KnownErrorCode | undefined {
  if (details.code) {
    const normalized = details.code.trim();
    if (isKnownErrorCode(normalized)) {
      return normalized;
    }
  }

  const haystacks = [details.detail, details.code, details.message, details.rawText]
    .filter((item): item is string => Boolean(item?.trim()))
    .join(" | ");

  if (!haystacks) {
    return undefined;
  }

  for (const candidate of CODE_SCAN_PRIORITY) {
    if (haystacks.includes(candidate)) {
      return candidate;
    }
  }

  if (isNetworkPattern(haystacks)) {
    return "network_error";
  }

  if (details.status === 401 || details.status === 403) {
    if (haystacks.toLowerCase().includes("confirm")) {
      return "confirmation_required";
    }
    return "auth_error";
  }
  if (details.status === 413) {
    return "request_too_large";
  }
  if (details.status === 429) {
    return "rate_limit";
  }
  if (details.status !== undefined && details.status >= 500) {
    return "server_error";
  }

  return undefined;
}

export function translateErrorCode(
  input: ErrorTranslateInput,
  locale: Locale,
  fallback?: string,
): string {
  const details = extractErrorDetails(input);
  const code = matchErrorCode(details);

  if (code === "reference_limit_exceeded") {
    if (details.maxReferences !== undefined && details.actualReferences !== undefined) {
      return ERROR_CODE_MESSAGES.reference_limit_exceeded[locale]
        .replaceAll("{max}", String(details.maxReferences))
        .replaceAll("{actual}", String(details.actualReferences));
    }
    return ERROR_CODE_MESSAGES.reference_limit_exceeded_generic[locale];
  }

  if (code) {
    return ERROR_CODE_MESSAGES[code][locale];
  }

  if (details.rawText) {
    return details.rawText;
  }

  if (fallback) {
    return fallback;
  }

  return locale === "zh-CN"
    ? "操作未能完成，请稍后重试。"
    : "Operation could not be completed. Please try again.";
}
