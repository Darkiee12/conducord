import { isActivityEmbedded } from "./context.ts";

export interface ActivityProxyUrlOptions {
  readonly prefix?: string;
  readonly embedded?: boolean;
  readonly search?: string;
}

const DEFAULT_PROXY_PREFIX = "/.proxy";

const normalizePrefix = (raw: string): string => {
  const trimmed = raw.trim();

  if (trimmed.length === 0 || trimmed === "/") {
    return "";
  }

  const withLeading = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;

  return withLeading.endsWith("/") ? withLeading.slice(0, -1) : withLeading;
};

const normalizePath = (path: string): string => (path.startsWith("/") ? path : `/${path}`);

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
} as const;
