import {
  authenticate,
  authorize,
  captureLog,
  close,
  context,
  getChannel,
  getInstanceConnectedParticipants,
  openExternalLink,
  openInviteDialog,
  ready,
  sendRaw,
  shareLink,
} from "./commands.ts";
import { isActivityEmbedded, parseActivityContext } from "./context.ts";
import { currentUserUpdate, layoutModeUpdate, participantsUpdate, subscribe } from "./events.ts";
import {
  ActivityTransport as ActivityTransportServiceTag,
  liveActivityTransport,
  memoryActivityTransport,
  testActivityTransport,
} from "./transport.ts";

export {
  ActivityLayoutMode,
  ActivityOpcode,
  ActivityPlatform,
  DEFAULT_ACTIVITY_SDK_VERSION,
  DEFAULT_ALLOWED_ORIGINS,
  HANDSHAKE_SDK_VERSION_MINIMUM_MOBILE_VERSION,
  RpcCloseCode,
  RpcErrorCode,
  type ActivityClosePayload,
  type ActivityHandshakePayload,
  type ActivityJsonValue,
  type ActivityRpcArgs,
  type ActivityWireFrame,
  type ActivityWireMessage,
} from "./constants.ts";

export {
  isActivityEmbedded,
  parseActivityContext,
  parseMajorMobileVersion,
  resolveDefaultHostWindow,
  resolveRpcServerSource,
  type ActivityContext,
  type ActivityHostWindow,
  type ActivityMessageEventLike,
  type ActivityPostMessageTarget,
} from "./context.ts";

export {
  ActivityCloseError,
  ActivityDecodeError,
  ActivityNotEmbeddedError,
  ActivityRpcError,
  ActivityTimeoutError,
  type ActivityError,
} from "./errors.ts";

export {
  ActivityChannelSchema,
  ActivityUserSchema,
  AuthenticateApplicationSchema,
  AuthenticateResponseSchema,
  AuthorizeResponseSchema,
  CaptureLogLevel,
  OpenExternalLinkResponseSchema,
  ParticipantsResponseSchema,
  ShareLinkResponseSchema,
  authenticate,
  authorize,
  captureLog,
  close,
  context,
  getChannel,
  getInstanceConnectedParticipants,
  openExternalLink,
  openInviteDialog,
  ready,
  sendRaw,
  shareLink,
  type ActivityChannel,
  type ActivityUser,
  type AuthenticateInput,
  type AuthenticateResponse,
  type AuthorizeInput,
  type AuthorizeResponse,
  type CaptureLogInput,
  type GetChannelInput,
  type OpenExternalLinkInput,
  type OpenExternalLinkResponse,
  type ParticipantsResponse,
  type ShareLinkInput,
  type ShareLinkResponse,
} from "./commands.ts";

export {
  ActivityLayoutModeUpdateSchema,
  currentUserUpdate,
  layoutModeUpdate,
  participantsUpdate,
  subscribe,
  type ActivityLayoutModeUpdate,
} from "./events.ts";

export { ActivityProxy, type ActivityProxyUrlOptions } from "./proxy.ts";

export {
  liveActivityTransport,
  memoryActivityTransport,
  testActivityTransport,
  type ActivityCommandHandler,
  type ActivityReadyConfig,
  type ActivityReadyPayload,
  type ActivitySendOptions,
  type ActivitySentCommand,
  type ActivityTransportLiveOptions,
  type ActivityTransportService,
  type ActivityTransportTestOptions,
  type MemoryActivityTransportHandle,
} from "./transport.ts";

export const ActivityTransport = Object.assign(ActivityTransportServiceTag, {
  live: liveActivityTransport,
  test: testActivityTransport,
  memory: memoryActivityTransport,
});

export const Activity = {
  isEmbedded: isActivityEmbedded,
  parseContext: parseActivityContext,
  ready,
  context,
  close,
  authorize,
  authenticate,
  openExternalLink,
  openInviteDialog,
  shareLink,
  getChannel,
  getInstanceConnectedParticipants,
  captureLog,
  sendRaw,
  subscribe,
  events: {
    participantsUpdate,
    currentUserUpdate,
    layoutModeUpdate,
  },
} as const;
