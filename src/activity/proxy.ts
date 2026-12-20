import { Array as Arr, Data, Effect, Option, Predicate, Schema, type Scope } from "effect";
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

type CompiledHost = Data.TaggedEnum<{
  readonly Exact: { readonly value: string };
  readonly Pattern: { readonly regex: RegExp };
}>;

const CompiledHost = Data.taggedEnum<CompiledHost>();

type CompiledPort = Data.TaggedEnum<{
  readonly Empty: {};
  readonly Exact: { readonly value: string };
  readonly Pattern: { readonly regex: RegExp };
}>;

const CompiledPort = Data.taggedEnum<CompiledPort>();

type CompiledPath = Data.TaggedEnum<{
  readonly Any: {};
  readonly Pattern: { readonly regex: RegExp };
}>;

const CompiledPath = Data.taggedEnum<CompiledPath>();

type CompiledPrefix = Data.TaggedEnum<{
  readonly Static: { readonly normalized: string };
  readonly Template: {
    readonly parts: ReadonlyArray<string>;
    readonly params: ReadonlyArray<string>;
  };
}>;

const CompiledPrefix = Data.taggedEnum<CompiledPrefix>();

const isExactHost = CompiledHost.$is("Exact");
const isEmptyPort = CompiledPort.$is("Empty");
const isExactPort = CompiledPort.$is("Exact");
const isPatternPath = CompiledPath.$is("Pattern");
const isStaticPrefix = CompiledPrefix.$is("Static");

interface CompiledMapping {
  readonly prefix: CompiledPrefix;
  readonly host: CompiledHost;
  readonly port: CompiledPort;
  readonly path: CompiledPath;
}

interface ResolvedRewriteContext {
  readonly baseUrl: string;
  readonly prefixHost: string;
  readonly proxyPrefix: string;
}

type PatchHandle = Data.TaggedEnum<{
  readonly Skipped: {};
  readonly Active: {
    readonly target: ActivityPatchTarget;
    readonly cleanups: ReadonlyArray<() => void>;
  };
}>;

const PatchHandle = Data.taggedEnum<PatchHandle>();

type DescriptorOwner = ActivityPatchTarget | ActivityPatchXhrPrototype;

const DEFAULT_PROXY_PREFIX = "/.proxy";
const SUBSTITUTION_REGEX = /\{([a-z]+)\}/g;
const SUBSTITUTION_TEST_REGEX = /\{[a-z]+\}/;
const REGEX_META_REGEX = /[.*+?^${}()|[\]\\]/g;
const PROTOCOL_PREFIX_REGEX = /^[a-z][a-z0-9+.-]*:\/\//i;
const PORT_SEGMENT_REGEX = /^(?:\d+|\{[a-z]+\})$/;

const patchedTargets = new WeakSet<ActivityPatchTarget>();

const GetAttributeFnSchema = Schema.declare(
  (value): value is ActivityPatchElementLike["getAttribute"] => Predicate.isFunction(value),
);

const SetAttributeFnSchema = Schema.declare(
  (value): value is ActivityPatchElementLike["setAttribute"] => Predicate.isFunction(value),
);

const HasAttributeFnSchema = Schema.declare(
  (value): value is ActivityPatchElementLike["hasAttribute"] => Predicate.isFunction(value),
);

const QuerySelectorAllFnSchema = Schema.declare(
  (value): value is ActivityPatchElementLike["querySelectorAll"] => Predicate.isFunction(value),
);

const ElementLikeSchema = Schema.Struct({
  getAttribute: GetAttributeFnSchema,
  setAttribute: SetAttributeFnSchema,
  hasAttribute: HasAttributeFnSchema,
  querySelectorAll: QuerySelectorAllFnSchema,
});

const GlobalLocationHrefSchema = Schema.Struct({
  location: Schema.Struct({
    href: Schema.String,
  }),
});

const GlobalWindowSchema = Schema.Struct({
  window: Schema.declare((value): value is ActivityPatchTarget => Predicate.isObject(value)),
});

const isElementLike = Schema.is(ElementLikeSchema);
const decodeGlobalLocationHref = Schema.decodeUnknownOption(GlobalLocationHrefSchema);
const isGlobalWindow = Schema.is(GlobalWindowSchema);
const decodeNonEmptyString = Schema.decodeUnknownOption(Schema.NonEmptyString);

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

const hasSubstitution = (segment: string): boolean => SUBSTITUTION_TEST_REGEX.test(segment);

const compilePrefix = (template: string): CompiledPrefix => {
  const parts: Array<string> = [];
  const params: Array<string> = [];
  let lastIndex = 0;

  for (const match of template.matchAll(SUBSTITUTION_REGEX)) {
    const name = match[1];

    if (name === undefined) {
      continue;
    }

    parts.push(template.slice(lastIndex, match.index));
    params.push(name);
    lastIndex = match.index + match[0].length;
  }

  if (params.length === 0) {
    return CompiledPrefix.Static({ normalized: normalizePrefix(template) });
  }

  parts.push(template.slice(lastIndex));

  return CompiledPrefix.Template({ parts, params });
};

const compileMapping = (mapping: ActivityUrlMapping): CompiledMapping => {
  const stripped = mapping.target.trim().replace(PROTOCOL_PREFIX_REGEX, "");
  const slashIndex = stripped.indexOf("/");
  const authority = slashIndex === -1 ? stripped : stripped.slice(0, slashIndex);
  const rawPath = slashIndex === -1 ? "" : stripped.slice(slashIndex);
  const normalizedPath = normalizePrefix(rawPath);
  const colonIndex = authority.lastIndexOf(":");

  const hasPort =
    colonIndex > 0 &&
    !authority.includes("]") &&
    PORT_SEGMENT_REGEX.test(authority.slice(colonIndex + 1));

  const hostPart = hasPort ? authority.slice(0, colonIndex) : authority;
  const portPart = hasPort ? authority.slice(colonIndex + 1) : undefined;

  const host = hasSubstitution(hostPart)
    ? CompiledHost.Pattern({ regex: compileSegmentPattern(hostPart, "[\\w-]+", "$") })
    : CompiledHost.Exact({ value: hostPart });

  const port =
    portPart === undefined
      ? CompiledPort.Empty()
      : hasSubstitution(portPart)
        ? CompiledPort.Pattern({ regex: compileSegmentPattern(portPart, "\\d+", "$") })
        : CompiledPort.Exact({ value: portPart });

  const path =
    normalizedPath.length > 0
      ? CompiledPath.Pattern({ regex: compileSegmentPattern(normalizedPath, "[\\w-]+", "(?=/|$)") })
      : CompiledPath.Any();

  return {
    prefix: compilePrefix(mapping.prefix),
    host,
    port,
    path,
  };
};

const trimSlashes = (value: string): string => {
  let start = 0;
  let end = value.length;

  while (start < end && value.charCodeAt(start) === 47) {
    start += 1;
  }

  while (end > start && value.charCodeAt(end - 1) === 47) {
    end -= 1;
  }

  return value.slice(start, end);
};

const joinThreePaths = (
  proxyPrefix: string,
  resolvedPrefix: string,
  remainderPath: string,
  preserveTrailingSlash: boolean,
): string => {
  let path = "";

  const a = trimSlashes(proxyPrefix);

  if (a.length > 0) {
    path += `/${a}`;
  }

  const b = trimSlashes(resolvedPrefix);

  if (b.length > 0) {
    path += `/${b}`;
  }

  const c = trimSlashes(remainderPath);

  if (c.length > 0) {
    path += `/${c}`;
  }

  if (path.length === 0) {
    return "/";
  }

  return preserveTrailingSlash ? `${path}/` : path;
};

const resolveCompiledPrefix = (
  prefix: CompiledPrefix,
  hostGroups: Readonly<Record<string, string>> | undefined,
  portGroups: Readonly<Record<string, string>> | undefined,
  pathGroups: Readonly<Record<string, string>> | undefined,
): string | undefined => {
  if (isStaticPrefix(prefix)) {
    return prefix.normalized;
  }

  let result = prefix.parts[0] ?? "";

  for (let i = 0; i < prefix.params.length; i += 1) {
    const name = prefix.params[i];

    if (name === undefined) {
      return undefined;
    }

    const replacement = hostGroups?.[name] ?? portGroups?.[name] ?? pathGroups?.[name];

    if (replacement === undefined) {
      return undefined;
    }

    result += replacement;
    result += prefix.parts[i + 1] ?? "";
  }

  return result;
};

const matchAndRewriteCompiled = (
  originalUrl: URL,
  compiled: CompiledMapping,
  context: ResolvedRewriteContext,
): Option.Option<URL> => {
  let hostGroups: Readonly<Record<string, string>> | undefined;

  if (isExactHost(compiled.host)) {
    if (originalUrl.hostname !== compiled.host.value) {
      return Option.none();
    }
  } else {
    const hostMatch = compiled.host.regex.exec(originalUrl.hostname);

    if (hostMatch === null) {
      return Option.none();
    }

    hostGroups = hostMatch.groups;
  }

  let portGroups: Readonly<Record<string, string>> | undefined;

  if (isEmptyPort(compiled.port)) {
    if (originalUrl.port.length !== 0) {
      return Option.none();
    }
  } else if (isExactPort(compiled.port)) {
    if (originalUrl.port !== compiled.port.value) {
      return Option.none();
    }
  } else {
    const portMatch = compiled.port.regex.exec(originalUrl.port);

    if (portMatch === null) {
      return Option.none();
    }

    portGroups = portMatch.groups;
  }

  let pathGroups: Readonly<Record<string, string>> | undefined;
  let remainderPath = originalUrl.pathname;

  if (isPatternPath(compiled.path)) {
    const pathMatch = compiled.path.regex.exec(originalUrl.pathname);

    if (pathMatch === null) {
      return Option.none();
    }

    pathGroups = pathMatch.groups;
    remainderPath = originalUrl.pathname.slice(pathMatch[0].length);
  }

  const resolvedPrefix = resolveCompiledPrefix(compiled.prefix, hostGroups, portGroups, pathGroups);

  if (resolvedPrefix === undefined) {
    return Option.none();
  }

  const preserveTrailingSlash =
    originalUrl.pathname.endsWith("/") && originalUrl.pathname.length > 1;

  const pathname = joinThreePaths(
    context.proxyPrefix,
    resolvedPrefix,
    remainderPath,
    preserveTrailingSlash,
  );

  const auth =
    originalUrl.username.length > 0 || originalUrl.password.length > 0
      ? `${originalUrl.username}${originalUrl.password.length > 0 ? `:${originalUrl.password}` : ""}@`
      : "";

  return Option.some(
    new URL(
      `${originalUrl.protocol}//${auth}${context.prefixHost}${pathname}${originalUrl.search}${originalUrl.hash}`,
    ),
  );
};

const resolveBaseUrl = (options?: ActivityRewriteUrlOptions): string =>
  Option.fromUndefinedOr(options?.baseUrl).pipe(
    Option.map((base) => (base instanceof URL ? base.toString() : base)),
    Option.orElse(() =>
      decodeGlobalLocationHref(globalThis).pipe(Option.map((root) => root.location.href)),
    ),
    Option.getOrElse(() => "https://localhost/"),
  );

const resolveRewriteContext = (options?: ActivityRewriteUrlOptions): ResolvedRewriteContext => {
  const baseUrl = resolveBaseUrl(options);
  const prefixHost = options?.prefixHost ?? new URL(baseUrl).host;

  const proxyPrefix =
    options?.proxyPrefix !== undefined ? normalizePrefix(options.proxyPrefix) : "";

  return { baseUrl, prefixHost, proxyPrefix };
};

const rewriteWithCompiled = (
  input: string | URL,
  compiledMappings: ReadonlyArray<CompiledMapping>,
  context: ResolvedRewriteContext,
): URL => {
  const parsed = input instanceof URL ? new URL(input.toString()) : new URL(input, context.baseUrl);

  if (
    context.proxyPrefix.length > 0 &&
    parsed.host === context.prefixHost &&
    (parsed.pathname === context.proxyPrefix ||
      parsed.pathname.startsWith(`${context.proxyPrefix}/`))
  ) {
    return parsed;
  }

  const parsedHref = parsed.toString();

  for (const mapping of compiledMappings) {
    const candidate = matchAndRewriteCompiled(parsed, mapping, context);

    if (Option.isSome(candidate) && candidate.value.toString() !== parsedHref) {
      return candidate.value;
    }
  }

  return parsed;
};

export const rewriteActivityUrl = (
  input: string | URL,
  mappings: ReadonlyArray<ActivityUrlMapping>,
  options?: ActivityRewriteUrlOptions,
): URL => rewriteWithCompiled(input, mappings.map(compileMapping), resolveRewriteContext(options));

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

interface ScriptReplacementCapabilities {
  readonly tagName: string;
  readonly createElement: (tagName: string) => ActivityPatchElementLike;
  readonly after: (node: ActivityPatchElementLike) => void;
  readonly remove: () => void;
}

const resolveScriptReplacement = (
  doc: ActivityPatchDocumentLike,
  element: ActivityPatchElementLike,
): Option.Option<ScriptReplacementCapabilities> =>
  Option.all({
    tagName: Option.fromUndefinedOr(element.tagName).pipe(
      Option.filter((tag) => tag.toLowerCase() === "script"),
    ),
    createElement: Option.fromUndefinedOr(doc.createElement),
    after: Option.fromUndefinedOr(element.after),
    remove: Option.fromUndefinedOr(element.remove),
  });

const applyScriptReplacement = (
  element: ActivityPatchElementLike,
  capabilities: ScriptReplacementCapabilities,
  nextSrc: string,
): void => {
  const replacement = capabilities.createElement(capabilities.tagName);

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
  capabilities.after(replacement);
  capabilities.remove();
};

const safeRewriteHref = Option.liftThrowable(
  (
    rawSrc: string,
    compiledMappings: ReadonlyArray<CompiledMapping>,
    context: ResolvedRewriteContext,
  ) => rewriteWithCompiled(rawSrc, compiledMappings, context).toString(),
);

const patchElementSrc = (
  doc: ActivityPatchDocumentLike,
  element: ActivityPatchElementLike,
  compiledMappings: ReadonlyArray<CompiledMapping>,
  context: ResolvedRewriteContext,
): void => {
  const nextSrcOption = decodeNonEmptyString(element.getAttribute("src")).pipe(
    Option.flatMap((rawSrc) =>
      safeRewriteHref(rawSrc, compiledMappings, context).pipe(
        Option.filter((nextSrc) => nextSrc !== rawSrc),
      ),
    ),
  );

  if (Option.isNone(nextSrcOption)) {
    return;
  }

  const nextSrc = nextSrcOption.value;

  Option.match(resolveScriptReplacement(doc, element), {
    onNone: () => {
      element.setAttribute("src", nextSrc);
    },
    onSome: (capabilities) => {
      applyScriptReplacement(element, capabilities, nextSrc);
    },
  });
};

const patchElementSubtree = (
  doc: ActivityPatchDocumentLike,
  element: ActivityPatchElementLike,
  compiledMappings: ReadonlyArray<CompiledMapping>,
  context: ResolvedRewriteContext,
): void => {
  if (element.hasAttribute("src")) {
    patchElementSrc(doc, element, compiledMappings, context);
  }

  for (const child of Array.from(element.querySelectorAll("[src]"))) {
    patchElementSrc(doc, child, compiledMappings, context);
  }
};

const resolveGlobalWindow = (): Option.Option<ActivityPatchTarget> =>
  Option.liftPredicate(isGlobalWindow)(globalThis).pipe(Option.map((root) => root.window));

const resolvePatchTarget = (
  config?: ActivityPatchUrlMappingsConfig,
): Option.Option<ActivityPatchTarget> =>
  Option.fromUndefinedOr(config?.target).pipe(Option.orElse(resolveGlobalWindow));

const resolvePatchRewriteContext = (
  target: ActivityPatchTarget,
  config?: ActivityPatchUrlMappingsConfig,
): ResolvedRewriteContext => {
  const rawBase = config?.baseUrl ?? target.location?.href ?? "https://localhost/";
  const baseUrl = rawBase instanceof URL ? rawBase.toString() : rawBase;
  const prefixHost = config?.prefixHost ?? target.location?.host ?? new URL(baseUrl).host;

  const proxyPrefix = config?.proxyPrefix !== undefined ? normalizePrefix(config.proxyPrefix) : "";

  return { baseUrl, prefixHost, proxyPrefix };
};

const patchFetchSurface = (
  target: ActivityPatchTarget,
  compiledMappings: ReadonlyArray<CompiledMapping>,
  context: ResolvedRewriteContext,
): Option.Option<() => void> =>
  Option.fromUndefinedOr(target.fetch).pipe(
    Option.map((rawFetch) => {
      const originalDescriptor = Object.getOwnPropertyDescriptor(target, "fetch");
      const originalFetch = rawFetch.bind(target);

      const patchedFetch: ActivityPatchFetchFn = async (input, init) => {
        if (Predicate.isString(input) || input instanceof URL) {
          return originalFetch(rewriteWithCompiled(input, compiledMappings, context), init);
        }

        if (input instanceof Request) {
          const remapped = rewriteWithCompiled(input.url, compiledMappings, context);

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
    }),
  );

const patchWebSocketSurface = (
  target: ActivityPatchTarget,
  compiledMappings: ReadonlyArray<CompiledMapping>,
  context: ResolvedRewriteContext,
): Option.Option<() => void> =>
  Option.fromUndefinedOr(target.WebSocket).pipe(
    Option.map((OriginalWebSocket) => {
      const originalDescriptor = Object.getOwnPropertyDescriptor(target, "WebSocket");

      class PatchedWebSocket extends OriginalWebSocket {
        constructor(url: string | URL, protocols?: string | Array<string>) {
          const remapped = rewriteWithCompiled(url, compiledMappings, context);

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
    }),
  );

const patchXhrSurface = (
  target: ActivityPatchTarget,
  compiledMappings: ReadonlyArray<CompiledMapping>,
  context: ResolvedRewriteContext,
): Option.Option<() => void> =>
  Option.fromUndefinedOr(target.XMLHttpRequest).pipe(
    Option.map((XhrCtor) => {
      const xhrPrototype = XhrCtor.prototype;
      const originalDescriptor = Object.getOwnPropertyDescriptor(xhrPrototype, "open");
      const originalOpen = xhrPrototype.open;

      const patchedOpen: ActivityPatchXhrPrototype["open"] = function (method, url, ...rest) {
        const remapped = rewriteWithCompiled(url, compiledMappings, context);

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
    }),
  );

const patchSrcSurface = (
  target: ActivityPatchTarget,
  compiledMappings: ReadonlyArray<CompiledMapping>,
  context: ResolvedRewriteContext,
): Option.Option<() => void> =>
  Option.all({
    doc: Option.fromUndefinedOr(target.document),
    Observer: Option.fromUndefinedOr(target.MutationObserver),
  }).pipe(
    Option.map(({ doc, Observer }) => {
      for (const element of Array.from(doc.querySelectorAll("[src]"))) {
        patchElementSrc(doc, element, compiledMappings, context);
      }

      const observer = new Observer((mutations) => {
        for (const mutation of mutations) {
          if (mutation.type === "attributes" && isElementLike(mutation.target)) {
            patchElementSrc(doc, mutation.target, compiledMappings, context);
          } else if (mutation.type === "childList") {
            for (const node of Array.from(mutation.addedNodes)) {
              if (isElementLike(node)) {
                patchElementSubtree(doc, node, compiledMappings, context);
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
    }),
  );

export const patchActivityUrlMappings = (
  mappings: ReadonlyArray<ActivityUrlMapping>,
  config?: ActivityPatchUrlMappingsConfig,
): Effect.Effect<void, never, Scope.Scope> =>
  Effect.acquireRelease(
    Effect.sync((): PatchHandle => {
      const targetOption = resolvePatchTarget(config).pipe(
        Option.filter((candidate) => !patchedTargets.has(candidate)),
      );

      if (Option.isNone(targetOption)) {
        return PatchHandle.Skipped();
      }

      const target = targetOption.value;
      const compiledMappings = mappings.map(compileMapping);
      const context = resolvePatchRewriteContext(target, config);

      patchedTargets.add(target);

      const surfaceCleanups: ReadonlyArray<Option.Option<() => void>> = [
        (config?.patchFetch ?? true)
          ? patchFetchSurface(target, compiledMappings, context)
          : Option.none(),
        (config?.patchWebSocket ?? true)
          ? patchWebSocketSurface(target, compiledMappings, context)
          : Option.none(),
        (config?.patchXhr ?? true)
          ? patchXhrSurface(target, compiledMappings, context)
          : Option.none(),
        (config?.patchSrcAttributes ?? false)
          ? patchSrcSurface(target, compiledMappings, context)
          : Option.none(),
      ];

      const cleanups = Arr.getSomes(surfaceCleanups);

      return PatchHandle.Active({ target, cleanups });
    }),
    (handle) =>
      Effect.sync(() => {
        PatchHandle.$match(handle, {
          Skipped: () => {},
          Active: ({ target, cleanups }) => {
            for (let index = cleanups.length - 1; index >= 0; index -= 1) {
              cleanups[index]?.();
            }

            patchedTargets.delete(target);
          },
        });
      }),
  ).pipe(Effect.asVoid);

export const activityProxyUrl = (path: string, options?: ActivityProxyUrlOptions): string => {
  const normalizedPath = normalizePath(path);
  const embedded = options?.embedded ?? isActivityEmbedded(options?.search);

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
};

export const ActivityProxy = {
  url: activityProxyUrl,
  rewriteUrl: rewriteActivityUrl,
  patchUrlMappings: patchActivityUrlMappings,
} as const;
