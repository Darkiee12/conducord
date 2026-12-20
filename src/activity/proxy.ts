import { Effect, Predicate, type Scope } from "effect";
import { isActivityEmbedded } from "./context.ts";

export interface ActivityProxyUrlOptions {
  readonly prefix?: string;
  readonly embedded?: boolean;
  readonly search?: string;
}

export interface ActivityUrlMapping {
  readonly prefix: string;
  readonly target: string;
}

export interface ActivityRewriteUrlOptions {
  readonly baseUrl?: string | URL;
  readonly prefixHost?: string;
  readonly proxyPrefix?: string;
}

export interface ActivityPatchAttributeLike {
  readonly name: string;
  readonly value: string;
}

export interface ActivityPatchElementLike {
  readonly tagName?: string;
  innerHTML?: string;
  readonly attributes?: Iterable<ActivityPatchAttributeLike>;
  readonly getAttribute: (name: string) => string | null;
  readonly setAttribute: (name: string, value: string) => void;
  readonly hasAttribute: (name: string) => boolean;
  readonly querySelectorAll: (selector: string) => Iterable<ActivityPatchElementLike>;
  readonly after?: (node: ActivityPatchElementLike) => void;
  readonly remove?: () => void;
}

export interface ActivityPatchDocumentLike {
  readonly querySelectorAll: (selector: string) => Iterable<ActivityPatchElementLike>;
  readonly createElement?: (tagName: string) => ActivityPatchElementLike;
}

export interface ActivityPatchMutationRecordLike {
  readonly type: string;
  readonly target: unknown;
  readonly addedNodes: Iterable<unknown>;
}

export interface ActivityPatchMutationObserverInstance {
  readonly observe: (
    target: ActivityPatchDocumentLike,
    options: {
      readonly attributeFilter?: ReadonlyArray<string>;
      readonly childList?: boolean;
      readonly subtree?: boolean;
    },
  ) => void;
  readonly disconnect: () => void;
}

export type ActivityPatchMutationObserverConstructor = new (
  callback: (mutations: ReadonlyArray<ActivityPatchMutationRecordLike>) => void,
) => ActivityPatchMutationObserverInstance;

export type ActivityPatchFetchFn = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

export type ActivityPatchWebSocketConstructor = new (
  url: string | URL,
  protocols?: string | Array<string>,
) => object;

export interface ActivityPatchXhrPrototype {
  open: (
    this: ActivityPatchXhrPrototype,
    method: string,
    url: string | URL,
    ...rest: ReadonlyArray<unknown>
  ) => void;
}

export interface ActivityPatchXhrConstructor {
  readonly prototype: ActivityPatchXhrPrototype;
}

export interface ActivityPatchTarget {
  readonly location?: {
    readonly href: string;
    readonly host: string;
    readonly protocol: string;
  };
  fetch?: ActivityPatchFetchFn;
  WebSocket?: ActivityPatchWebSocketConstructor;
  XMLHttpRequest?: ActivityPatchXhrConstructor;
  readonly document?: ActivityPatchDocumentLike;
  readonly MutationObserver?: ActivityPatchMutationObserverConstructor;
}

export interface ActivityPatchUrlMappingsConfig {
  readonly patchFetch?: boolean;
  readonly patchWebSocket?: boolean;
  readonly patchXhr?: boolean;
  readonly patchSrcAttributes?: boolean;
  readonly proxyPrefix?: string;
  readonly prefixHost?: string;
  readonly baseUrl?: string | URL;
  readonly target?: ActivityPatchTarget;
}

type DescriptorOwner = ActivityPatchTarget | ActivityPatchXhrPrototype;

const DEFAULT_PROXY_PREFIX = "/.proxy";
const SUBSTITUTION_REGEX = /\{([a-z]+)\}/g;
const REGEX_META_REGEX = /[.*+?^${}()|[\]\\]/g;
const PROTOCOL_PREFIX_REGEX = /^[a-z][a-z0-9+.-]*:\/\//i;

const patchedTargets = new WeakSet<ActivityPatchTarget>();

const isElementLike = (value: unknown): value is ActivityPatchElementLike =>
  Predicate.isObject(value) &&
  Predicate.hasProperty(value, "getAttribute") &&
  Predicate.isFunction(value.getAttribute) &&
  Predicate.hasProperty(value, "setAttribute") &&
  Predicate.isFunction(value.setAttribute) &&
  Predicate.hasProperty(value, "hasAttribute") &&
  Predicate.isFunction(value.hasAttribute) &&
  Predicate.hasProperty(value, "querySelectorAll") &&
  Predicate.isFunction(value.querySelectorAll);

const normalizePrefix = (raw: string): string => {
  const trimmed = raw.trim();

  if (trimmed.length === 0 || trimmed === "/") {
    return "";
  }

  const withLeading = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;

  return withLeading.endsWith("/") ? withLeading.slice(0, -1) : withLeading;
};

const normalizePath = (path: string): string => (path.startsWith("/") ? path : `/${path}`);

const compileSegmentPattern = (
  segment: string,
  capturePattern: string,
  anchorEnd: string,
): RegExp => {
  let pattern = "";
  let lastIndex = 0;

  for (const match of segment.matchAll(SUBSTITUTION_REGEX)) {
    const index = match.index;
    const name = match[1];

    if (name === undefined) {
      continue;
    }

    pattern += segment.slice(lastIndex, index).replace(REGEX_META_REGEX, "\\$&");
    pattern += `(?<${name}>${capturePattern})`;
    lastIndex = index + match[0].length;
  }

  pattern += segment.slice(lastIndex).replace(REGEX_META_REGEX, "\\$&");

  return new RegExp(`^${pattern}${anchorEnd}`);
};

interface CompiledTarget {
  readonly hostRegex: RegExp;
  readonly portRegex: RegExp | undefined;
  readonly pathRegex: RegExp | undefined;
}

const compileTarget = (rawTarget: string): CompiledTarget => {
  const stripped = rawTarget.trim().replace(PROTOCOL_PREFIX_REGEX, "");
  const slashIndex = stripped.indexOf("/");
  const authority = slashIndex === -1 ? stripped : stripped.slice(0, slashIndex);
  const rawPath = slashIndex === -1 ? "" : stripped.slice(slashIndex);
  const normalizedPath = normalizePrefix(rawPath);

  const colonIndex = authority.lastIndexOf(":");

  const hasPort =
    colonIndex > 0 &&
    !authority.includes("]") &&
    /^(?:\d+|\{[a-z]+\})$/.test(authority.slice(colonIndex + 1));

  const hostPart = hasPort ? authority.slice(0, colonIndex) : authority;
  const portPart = hasPort ? authority.slice(colonIndex + 1) : undefined;

  return {
    hostRegex: compileSegmentPattern(hostPart, "[\\w-]+", "$"),
    portRegex: portPart !== undefined ? compileSegmentPattern(portPart, "\\d+", "$") : undefined,
    pathRegex:
      normalizedPath.length > 0
        ? compileSegmentPattern(normalizedPath, "[\\w-]+", "(?=/|$)")
        : undefined,
  };
};

const joinPaths = (parts: ReadonlyArray<string>, preserveTrailingSlash: boolean): string => {
  const segments: Array<string> = [];

  for (const part of parts) {
    for (const segment of part.split("/")) {
      if (segment.length > 0) {
        segments.push(segment);
      }
    }
  }

  if (segments.length === 0) {
    return "/";
  }

  const joined = `/${segments.join("/")}`;

  return preserveTrailingSlash && !joined.endsWith("/") ? `${joined}/` : joined;
};

const substitutePrefix = (
  template: string,
  groups: Readonly<Record<string, string>>,
): string | undefined => {
  let result = "";
  let lastIndex = 0;

  for (const match of template.matchAll(SUBSTITUTION_REGEX)) {
    const index = match.index;
    const name = match[1];

    if (name === undefined) {
      continue;
    }

    const replacement = groups[name];

    if (replacement === undefined) {
      return undefined;
    }

    result += template.slice(lastIndex, index);
    result += replacement;
    lastIndex = index + match[0].length;
  }

  result += template.slice(lastIndex);

  return result;
};

const matchAndRewriteSingle = (
  originalUrl: URL,
  mapping: ActivityUrlMapping,
  prefixHost: string,
  proxyPrefix: string,
): URL | undefined => {
  const compiled = compileTarget(mapping.target);
  const hostMatch = compiled.hostRegex.exec(originalUrl.hostname);

  if (hostMatch === null) {
    return undefined;
  }

  let portGroups: Record<string, string> | undefined;

  if (compiled.portRegex !== undefined) {
    const portMatch = compiled.portRegex.exec(originalUrl.port);

    if (portMatch === null) {
      return undefined;
    }

    portGroups = portMatch.groups;
  } else if (originalUrl.port.length > 0) {
    return undefined;
  }

  let remainderPath = originalUrl.pathname;
  let pathGroups: Record<string, string> | undefined;

  if (compiled.pathRegex !== undefined) {
    const pathMatch = compiled.pathRegex.exec(originalUrl.pathname);

    if (pathMatch === null) {
      return undefined;
    }

    pathGroups = pathMatch.groups;
    remainderPath = originalUrl.pathname.slice(pathMatch[0].length);
  }

  const groups = {
    ...hostMatch.groups,
    ...portGroups,
    ...pathGroups,
  };

  const resolvedPrefix = substitutePrefix(mapping.prefix, groups);

  if (resolvedPrefix === undefined) {
    return undefined;
  }

  const preserveTrailingSlash =
    originalUrl.pathname.endsWith("/") && originalUrl.pathname.length > 1;

  const rewritten = new URL(originalUrl.toString());

  rewritten.port = "";
  rewritten.host = prefixHost;
  rewritten.pathname = joinPaths(
    [proxyPrefix, resolvedPrefix, remainderPath],
    preserveTrailingSlash,
  );

  return rewritten;
};

const readGlobalLocationHref = (): string | undefined => {
  const root: unknown = globalThis;

  if (
    !Predicate.isObject(root) ||
    !Predicate.hasProperty(root, "location") ||
    !Predicate.isObject(root.location) ||
    !Predicate.hasProperty(root.location, "href")
  ) {
    return undefined;
  }

  return Predicate.isString(root.location.href) ? root.location.href : undefined;
};

const resolveBaseUrl = (options?: ActivityRewriteUrlOptions): string => {
  if (options?.baseUrl !== undefined) {
    return options.baseUrl instanceof URL ? options.baseUrl.toString() : options.baseUrl;
  }

  return readGlobalLocationHref() ?? "https://localhost/";
};

export const rewriteActivityUrl = (
  input: string | URL,
  mappings: ReadonlyArray<ActivityUrlMapping>,
  options?: ActivityRewriteUrlOptions,
): URL => {
  const baseUrl = resolveBaseUrl(options);
  const parsed = input instanceof URL ? new URL(input.toString()) : new URL(input, baseUrl);
  const prefixHost = options?.prefixHost ?? new URL(baseUrl).host;

  const proxyPrefix =
    options?.proxyPrefix !== undefined ? normalizePrefix(options.proxyPrefix) : "";

  if (
    proxyPrefix.length > 0 &&
    parsed.host === prefixHost &&
    (parsed.pathname === proxyPrefix || parsed.pathname.startsWith(`${proxyPrefix}/`))
  ) {
    return parsed;
  }

  for (const mapping of mappings) {
    const candidate = matchAndRewriteSingle(parsed, mapping, prefixHost, proxyPrefix);

    if (candidate !== undefined && candidate.toString() !== parsed.toString()) {
      return candidate;
    }
  }

  return parsed;
};

const restoreDescriptor = (
  owner: DescriptorOwner,
  key: PropertyKey,
  descriptor: PropertyDescriptor | undefined,
): void => {
  if (descriptor !== undefined) {
    Object.defineProperty(owner, key, descriptor);
  } else {
    Reflect.deleteProperty(owner, key);
  }
};

const pickBaseRequestInit = (request: Request): RequestInit => ({
  method: request.method,
  headers: request.headers,
  mode: request.mode,
  credentials: request.credentials,
  cache: request.cache,
  redirect: request.redirect,
  referrer: request.referrer,
  referrerPolicy: request.referrerPolicy,
  integrity: request.integrity,
  keepalive: request.keepalive,
  signal: request.signal,
});

const cloneRequestWithUrl = async (
  request: Request,
  remappedUrl: string,
  overrideInit?: RequestInit,
): Promise<Request> => {
  const init: RequestInit = {
    ...pickBaseRequestInit(request),
    ...overrideInit,
  };

  const method = init.method ?? request.method;

  if (overrideInit?.body === undefined && method !== "GET" && method !== "HEAD") {
    const blob = await request.blob();

    if (blob.size > 0) {
      init.body = blob;
    }
  }

  return new Request(remappedUrl, init);
};

const recreateScriptElement = (
  doc: ActivityPatchDocumentLike,
  element: ActivityPatchElementLike,
  nextSrc: string,
): boolean => {
  if (
    element.tagName === undefined ||
    element.tagName.toLowerCase() !== "script" ||
    doc.createElement === undefined ||
    element.after === undefined ||
    element.remove === undefined
  ) {
    return false;
  }

  const replacement = doc.createElement(element.tagName);

  if (element.innerHTML !== undefined && element.innerHTML.length > 0) {
    replacement.innerHTML = element.innerHTML;
  }

  if (element.attributes !== undefined) {
    for (const attribute of Array.from(element.attributes)) {
      if (attribute.name.toLowerCase() === "src") {
        continue;
      }

      replacement.setAttribute(attribute.name, attribute.value);
    }
  }

  replacement.setAttribute("src", nextSrc);
  element.after(replacement);
  element.remove();

  return true;
};

const patchElementSrc = (
  doc: ActivityPatchDocumentLike,
  element: ActivityPatchElementLike,
  mappings: ReadonlyArray<ActivityUrlMapping>,
  rewriteOptions: ActivityRewriteUrlOptions,
): void => {
  const rawSrc = element.getAttribute("src");

  if (rawSrc === null || rawSrc.length === 0) {
    return;
  }

  try {
    const remapped = rewriteActivityUrl(rawSrc, mappings, rewriteOptions);
    const nextSrc = remapped.toString();

    if (nextSrc === rawSrc) {
      return;
    }

    if (recreateScriptElement(doc, element, nextSrc)) {
      return;
    }

    element.setAttribute("src", nextSrc);
  } catch {
    return;
  }
};

const patchElementSubtree = (
  doc: ActivityPatchDocumentLike,
  element: ActivityPatchElementLike,
  mappings: ReadonlyArray<ActivityUrlMapping>,
  rewriteOptions: ActivityRewriteUrlOptions,
): void => {
  if (element.hasAttribute("src")) {
    patchElementSrc(doc, element, mappings, rewriteOptions);
  }

  for (const child of Array.from(element.querySelectorAll("[src]"))) {
    patchElementSrc(doc, child, mappings, rewriteOptions);
  }
};

const resolveGlobalWindow = (): ActivityPatchTarget | undefined => {
  const root: unknown = globalThis;

  if (
    !Predicate.isObject(root) ||
    !Predicate.hasProperty(root, "window") ||
    !Predicate.isObject(root.window)
  ) {
    return undefined;
  }

  return root.window;
};

const resolvePatchTarget = (
  config?: ActivityPatchUrlMappingsConfig,
): ActivityPatchTarget | undefined => {
  if (config?.target !== undefined) {
    return config.target;
  }

  return resolveGlobalWindow();
};

const buildRewriteOptions = (
  target: ActivityPatchTarget,
  config?: ActivityPatchUrlMappingsConfig,
): ActivityRewriteUrlOptions => {
  const baseUrl = config?.baseUrl ?? target.location?.href ?? "https://localhost/";
  const prefixHost = config?.prefixHost ?? target.location?.host;

  return {
    baseUrl,
    ...(prefixHost !== undefined ? { prefixHost } : undefined),
    ...(config?.proxyPrefix !== undefined ? { proxyPrefix: config.proxyPrefix } : undefined),
  };
};

const patchFetchSurface = (
  target: ActivityPatchTarget,
  mappings: ReadonlyArray<ActivityUrlMapping>,
  rewriteOptions: ActivityRewriteUrlOptions,
): (() => void) | undefined => {
  if (target.fetch === undefined) {
    return undefined;
  }

  const originalDescriptor = Object.getOwnPropertyDescriptor(target, "fetch");
  const originalFetch = target.fetch.bind(target);

  const patchedFetch: ActivityPatchFetchFn = async (input, init) => {
    if (Predicate.isString(input) || input instanceof URL) {
      const remapped = rewriteActivityUrl(input, mappings, rewriteOptions);

      return originalFetch(remapped, init);
    }

    if (input instanceof Request) {
      const remapped = rewriteActivityUrl(input.url, mappings, rewriteOptions);

      if (remapped.toString() === input.url) {
        return originalFetch(input, init);
      }

      const cloned = await cloneRequestWithUrl(input, remapped.toString(), init);

      return originalFetch(cloned);
    }

    return originalFetch(input, init);
  };

  target.fetch = patchedFetch;

  return () => {
    restoreDescriptor(target, "fetch", originalDescriptor);
  };
};

const patchWebSocketSurface = (
  target: ActivityPatchTarget,
  mappings: ReadonlyArray<ActivityUrlMapping>,
  rewriteOptions: ActivityRewriteUrlOptions,
): (() => void) | undefined => {
  if (target.WebSocket === undefined) {
    return undefined;
  }

  const originalDescriptor = Object.getOwnPropertyDescriptor(target, "WebSocket");
  const OriginalWebSocket = target.WebSocket;

  class PatchedWebSocket extends OriginalWebSocket {
    constructor(url: string | URL, protocols?: string | Array<string>) {
      const remapped = rewriteActivityUrl(url, mappings, rewriteOptions);

      if (protocols !== undefined) {
        super(remapped, protocols);
      } else {
        super(remapped);
      }
    }
  }

  target.WebSocket = PatchedWebSocket;

  return () => {
    restoreDescriptor(target, "WebSocket", originalDescriptor);
  };
};

const patchXhrSurface = (
  target: ActivityPatchTarget,
  mappings: ReadonlyArray<ActivityUrlMapping>,
  rewriteOptions: ActivityRewriteUrlOptions,
): (() => void) | undefined => {
  if (target.XMLHttpRequest === undefined) {
    return undefined;
  }

  const xhrPrototype = target.XMLHttpRequest.prototype;
  const originalDescriptor = Object.getOwnPropertyDescriptor(xhrPrototype, "open");
  const originalOpen = xhrPrototype.open;

  const patchedOpen: ActivityPatchXhrPrototype["open"] = function (method, url, ...rest) {
    const remapped = rewriteActivityUrl(url, mappings, rewriteOptions);

    if (rest.length === 0) {
      originalOpen.call(this, method, remapped.toString());

      return;
    }

    originalOpen.call(this, method, remapped.toString(), ...rest);
  };

  Object.defineProperty(xhrPrototype, "open", {
    configurable: true,
    writable: true,
    value: patchedOpen,
  });

  return () => {
    restoreDescriptor(xhrPrototype, "open", originalDescriptor);
  };
};

const patchSrcSurface = (
  target: ActivityPatchTarget,
  mappings: ReadonlyArray<ActivityUrlMapping>,
  rewriteOptions: ActivityRewriteUrlOptions,
): (() => void) | undefined => {
  if (target.document === undefined || target.MutationObserver === undefined) {
    return undefined;
  }

  const doc = target.document;

  for (const element of Array.from(doc.querySelectorAll("[src]"))) {
    patchElementSrc(doc, element, mappings, rewriteOptions);
  }

  const observer = new target.MutationObserver((mutations) => {
    for (const mutation of mutations) {
      if (mutation.type === "attributes" && isElementLike(mutation.target)) {
        patchElementSrc(doc, mutation.target, mappings, rewriteOptions);
      } else if (mutation.type === "childList") {
        for (const node of Array.from(mutation.addedNodes)) {
          if (isElementLike(node)) {
            patchElementSubtree(doc, node, mappings, rewriteOptions);
          }
        }
      }
    }
  });

  observer.observe(doc, {
    attributeFilter: ["src"],
    childList: true,
    subtree: true,
  });

  return () => {
    observer.disconnect();
  };
};

export const patchActivityUrlMappings = (
  mappings: ReadonlyArray<ActivityUrlMapping>,
  config?: ActivityPatchUrlMappingsConfig,
): Effect.Effect<void, never, Scope.Scope> =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const target = resolvePatchTarget(config);

      if (target === undefined || patchedTargets.has(target)) {
        return () => {};
      }

      patchedTargets.add(target);

      const cleanups: Array<() => void> = [];
      const rewriteOptions = buildRewriteOptions(target, config);

      const pushCleanup = (cleanup: (() => void) | undefined): void => {
        if (cleanup !== undefined) {
          cleanups.push(cleanup);
        }
      };

      if (config?.patchFetch ?? true) {
        pushCleanup(patchFetchSurface(target, mappings, rewriteOptions));
      }

      if (config?.patchWebSocket ?? true) {
        pushCleanup(patchWebSocketSurface(target, mappings, rewriteOptions));
      }

      if (config?.patchXhr ?? true) {
        pushCleanup(patchXhrSurface(target, mappings, rewriteOptions));
      }

      if (config?.patchSrcAttributes ?? false) {
        pushCleanup(patchSrcSurface(target, mappings, rewriteOptions));
      }

      return () => {
        for (let index = cleanups.length - 1; index >= 0; index -= 1) {
          cleanups[index]?.();
        }

        patchedTargets.delete(target);
      };
    }),
    (release) => Effect.sync(release),
  ).pipe(Effect.asVoid);

export const ActivityProxy = {
  url: (path: string, options?: ActivityProxyUrlOptions): string => {
    const embedded =
      options?.embedded !== undefined ? options.embedded : isActivityEmbedded(options?.search);

    const normalizedPath = normalizePath(path);

    if (!embedded) {
      return normalizedPath;
    }

    const prefix = normalizePrefix(options?.prefix ?? DEFAULT_PROXY_PREFIX);

    if (prefix.length === 0) {
      return normalizedPath;
    }

    if (normalizedPath === prefix || normalizedPath.startsWith(`${prefix}/`)) {
      return normalizedPath;
    }

    return `${prefix}${normalizedPath}`;
  },
  rewriteUrl: rewriteActivityUrl,
  patchUrlMappings: patchActivityUrlMappings,
} as const;
