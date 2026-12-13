import {
  Converter,
  IntersectionType,
  ReflectionKind,
  UnionType,
} from "typedoc";

const EFFECT_FACTORY_RE =
  /(?:Schema\.(?:TaggedError|TaggedClass|Class|ErrorClass)|Data\.TaggedError|Context\.Tag|Context\.Service|ServiceMap\.Service|Effect\.Service|Error\.TaggedError)\b|\)\(/;

const TS_UTILITY_URLS = new Map([
  ["Partial", "https://www.typescriptlang.org/docs/handbook/utility-types.html#partialtype"],
  ["Required", "https://www.typescriptlang.org/docs/handbook/utility-types.html#requiredtype"],
  ["Readonly", "https://www.typescriptlang.org/docs/handbook/utility-types.html#readonlytype"],
  ["Record", "https://www.typescriptlang.org/docs/handbook/utility-types.html#recordkeys-type"],
  ["Pick", "https://www.typescriptlang.org/docs/handbook/utility-types.html#picktype-keys"],
  ["Omit", "https://www.typescriptlang.org/docs/handbook/utility-types.html#omittype-keys"],
  ["Exclude", "https://www.typescriptlang.org/docs/handbook/utility-types.html#excludeuniontype-excludedmembers"],
  ["Extract", "https://www.typescriptlang.org/docs/handbook/utility-types.html#extracttype-union"],
  ["NonNullable", "https://www.typescriptlang.org/docs/handbook/utility-types.html#nonnullabletype"],
  ["Parameters", "https://www.typescriptlang.org/docs/handbook/utility-types.html#parameterstype"],
  ["ReturnType", "https://www.typescriptlang.org/docs/handbook/utility-types.html#returntypetype"],
  ["InstanceType", "https://www.typescriptlang.org/docs/handbook/utility-types.html#instancetypetype"],
  ["Awaited", "https://www.typescriptlang.org/docs/handbook/utility-types.html#awaitedtype"],
  ["Promise", "https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Promise"],
  ["ReadonlyArray", "https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Array"],
  ["Uint8Array", "https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Uint8Array"],
  ["Error", "https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Error"],
  ["URL", "https://developer.mozilla.org/en-US/docs/Web/API/URL"],
  ["Blob", "https://developer.mozilla.org/en-US/docs/Web/API/Blob"],
  ["Request", "https://developer.mozilla.org/en-US/docs/Web/API/Request"],
  ["Response", "https://developer.mozilla.org/en-US/docs/Web/API/Response"],
  ["Headers", "https://developer.mozilla.org/en-US/docs/Web/API/Headers"],
  ["FormData", "https://developer.mozilla.org/en-US/docs/Web/API/FormData"],
  ["AbortSignal", "https://developer.mozilla.org/en-US/docs/Web/API/AbortSignal"],
  ["WebSocket", "https://developer.mozilla.org/en-US/docs/Web/API/WebSocket"],
]);

const EFFECT_HTTP_MODULES = new Set([
  "HttpClient",
  "HttpClientError",
  "HttpClientRequest",
  "HttpClientResponse",
  "HttpBody",
  "HttpBodyError",
  "HttpHeaders",
  "HttpMethod",
  "HttpRouter",
  "HttpServer",
  "HttpServerRequest",
  "HttpServerResponse",
  "Url",
  "UrlParams",
]);

const resolveEffectUrl = (symbolName, fileName) => {
  if (fileName) {
    const match = fileName.match(/node_modules\/effect\/(?:src|dist)\/(.+?)(?:\.d)?\.ts$/);
    if (match) {
      const mod = match[1].replace(/^unstable\//, "");
      if (mod.startsWith("internal/")) return "https://effect.website/docs/v4/api/effect/Effect";
      return `https://effect.website/docs/v4/api/effect/${mod}`;
    }
  }
  if (!symbolName) return undefined;
  const root = symbolName.split(".")[0];
  if (EFFECT_HTTP_MODULES.has(root)) {
    return `https://effect.website/docs/v4/api/effect/http/${root}`;
  }
  if (root === "YieldableError") return "https://effect.website/docs/v4/api/effect/Cause";
  if (root === "MakeOptions" || root === "SchemaError") {
    return "https://effect.website/docs/v4/api/effect/Schema";
  }
  if (root === "Utc") return "https://effect.website/docs/v4/api/effect/DateTime";
  return `https://effect.website/docs/v4/api/effect/${root}`;
};

const isEffectFactoryRef = (ref) => {
  if (!ref) return false;
  const text = typeof ref.name === "string" ? ref.name : String(ref);
  return EFFECT_FACTORY_RE.test(text);
};

const isInternalBrandProp = (refl) => {
  if (refl.kind !== ReflectionKind.Property) return false;
  if (refl.name !== "brand" || !refl.flags?.isReadonly) return false;
  const typeStr = refl.type ? refl.type.toString() : "";
  return typeStr.includes("symbol") || typeStr.includes("brand");
};

const stripNodeModulesSources = (target) => {
  if (!target || !Array.isArray(target.sources)) return;
  const filtered = target.sources.filter(
    (s) => s?.fileName && !s.fileName.includes("node_modules/"),
  );
  target.sources = filtered.length > 0 ? filtered : undefined;
};

const isBloatedType = (type) => {
  if (!type) return false;
  return type.toString().length > 160;
};

const removeUndefinedFromType = (type) => {
  if (!type) return type;
  if (type instanceof UnionType) {
    const rest = type.types.filter((t) => !(t.type === "intrinsic" && t.name === "undefined"));
    if (rest.length === 1) return rest[0];
    if (rest.length !== type.types.length) return UnionType.create(rest);
  }
  return type;
};

const preserveAstTypeNode = (context, refl, declTypeNode, isOptional) => {
  if (!declTypeNode || !isBloatedType(refl.type)) return;
  try {
    let converted = context.converter.convertType(context.withScope(refl), declTypeNode);
    if (!converted) return;
    if (isOptional) {
      converted = removeUndefinedFromType(converted);
    }
    if (converted.toString().length < refl.type.toString().length) {
      refl.type = converted;
    }
  } catch {
    // Keep TypeDoc's resolved type if AST node conversion fails
  }
};

const flattenIntersection = (type) => {
  if (!type) return [];
  if (type.type === "intersection" && Array.isArray(type.types)) {
    return type.types.flatMap(flattenIntersection);
  }
  return [type];
};

const cleanTaggedErrorExtends = (refl) => {
  if (refl.kind !== ReflectionKind.Class || !Array.isArray(refl.extendedTypes)) return;
  const cleaned = [];
  for (const ext of refl.extendedTypes) {
    if (ext?.type === "intersection") {
      const parts = flattenIntersection(ext);
      const hasYieldable = parts.some(
        (t) => t.type === "reference" && t.name === "YieldableError",
      );
      if (hasYieldable) {
        const keep = parts.filter((t) => {
          if (t.type === "reflection") return false;
          if (t.type === "typeOperator" && t.target?.type === "reflection") return false;
          return true;
        });
        if (keep.length === 1) {
          cleaned.push(keep[0]);
        } else if (keep.length > 1) {
          cleaned.push(new IntersectionType(keep));
        }
        continue;
      }
    }
    cleaned.push(ext);
  }
  refl.extendedTypes = cleaned;
};

const ACRONYMS = new Map([
  ["api", "API"],
  ["http", "HTTP"],
  ["https", "HTTPS"],
  ["json", "JSON"],
  ["rest", "REST"],
  ["rpc", "RPC"],
  ["url", "URL"],
  ["oauth2", "OAuth2"],
  ["cdn", "CDN"],
  ["ed25519", "Ed25519"],
  ["dm", "DM"],
  ["dms", "DMs"],
  ["id", "ID"],
  ["ids", "IDs"],
  ["jsx", "JSX"],
  ["hmr", "HMR"],
  ["vps", "VPS"],
  ["nsfw", "NSFW"],
  ["cli", "CLI"],
  ["v2", "V2"],
  ["v10", "v10"],
  ["vs", "vs."],
]);

const MINOR_WORDS = new Set(["and", "or", "of", "the", "in", "for", "to", "a", "an", "with"]);

const formatSlug = (slug) => {
  const words = slug
    .replace(/\.[a-z0-9]+$/i, "")
    .split(/[-_/]+/)
    .filter(Boolean);
  return words
    .map((word, idx) => {
      const lower = word.toLowerCase();
      if (ACRONYMS.has(lower)) return ACRONYMS.get(lower);
      if (idx > 0 && MINOR_WORDS.has(lower)) return lower;
      return lower.charAt(0).toUpperCase() + lower.slice(1);
    })
    .join(" ");
};

const formatSeeUrl = (rawUrl) => {
  if (!URL.canParse(rawUrl)) {
    return null;
  }
  const url = new URL(rawUrl);

  const pathParts = url.pathname.split("/").filter(Boolean);
  const hash = url.hash ? url.hash.slice(1) : "";

  if (url.hostname === "discord.com" && url.pathname.startsWith("/developers/docs/")) {
    const docParts = pathParts.slice(2);
    const last = docParts[docParts.length - 1] ?? "";
    const prev = docParts[docParts.length - 2] ?? "";
    const pageTitle =
      (last === "reference" || last === "overview") && prev
        ? `${formatSlug(prev)} ${formatSlug(last)}`
        : formatSlug(last || prev || "Documentation");
    const label = hash
      ? `Discord Docs: ${pageTitle} — ${formatSlug(hash)}`
      : `Discord Docs: ${pageTitle}`;
    return `[${label}](${rawUrl})`;
  }

  if (url.hostname === "darkiee12.github.io" && url.pathname.startsWith("/conducord/")) {
    const docParts = pathParts.slice(1);
    const last = docParts[docParts.length - 1] ?? "Documentation";
    const localHref = `${url.pathname}${url.hash}`;
    const label = hash
      ? `Conducord Docs: ${formatSlug(last)} — ${formatSlug(hash)}`
      : `Conducord Docs: ${formatSlug(last)}`;
    return `[${label}](${localHref})`;
  }

  if (url.hostname === "darkiee12.github.io" && url.pathname.startsWith("/effecord/")) {
    const docParts = pathParts.slice(1);
    const last = docParts[docParts.length - 1] ?? "Documentation";
    const label = hash
      ? `Effecord Docs: ${formatSlug(last)} — ${formatSlug(hash)}`
      : `Effecord Docs: ${formatSlug(last)}`;
    return `[${label}](${rawUrl})`;
  }

  if (url.hostname === "effect.website") {
    const last = pathParts[pathParts.length - 1] ?? "Docs";
    return `[Effect Docs: ${formatSlug(last)}](${rawUrl})`;
  }

  const tail = pathParts[pathParts.length - 1];
  const label = tail ? `${url.hostname}: ${formatSlug(tail)}` : url.hostname;
  return `[${label}](${rawUrl})`;
};

const maskSeeTags = (target) => {
  const tags = target?.comment?.blockTags;
  if (!Array.isArray(tags)) return;
  for (const tag of tags) {
    if (tag.tag !== "@see" || !Array.isArray(tag.content)) continue;
    for (const part of tag.content) {
      if (part?.kind !== "text" || typeof part.text !== "string") continue;
      const trimmed = part.text.trim();
      if (/^https?:\/\/\S+$/.test(trimmed)) {
        const masked = formatSeeUrl(trimmed);
        if (masked) {
          part.text = masked;
        }
      }
    }
  }
};

export function load(app) {
  app.converter.addUnknownSymbolResolver((ref, _refl, _part, symbolId) => {
    const symName = ref.symbolReference?.path?.map((p) => p.path).join(".");
    if (ref.moduleSource === "effect") {
      return resolveEffectUrl(symName, symbolId?.fileName);
    }
    if (ref.moduleSource === "effecord") {
      return "https://darkiee12.github.io/effecord/api/";
    }
    if (
      (ref.moduleSource === "typescript" ||
        ref.moduleSource === "bun-types" ||
        ref.moduleSource === "@types/node" ||
        !ref.moduleSource) &&
      symName &&
      TS_UTILITY_URLS.has(symName)
    ) {
      return TS_UTILITY_URLS.get(symName);
    }
    return undefined;
  });

  app.converter.on(Converter.EVENT_CREATE_DECLARATION, (context, refl) => {
    if (
      refl.kind !== ReflectionKind.Property &&
      refl.kind !== ReflectionKind.Variable &&
      refl.kind !== ReflectionKind.TypeAlias
    ) {
      return;
    }
    const sym = context.getSymbolFromReflection(refl);
    const decl = sym?.getDeclarations()?.[0];
    if (decl?.type) {
      preserveAstTypeNode(context, refl, decl.type, Boolean(refl.flags?.isOptional));
    }
  });

  app.converter.on(Converter.EVENT_CREATE_PARAMETER, (context, paramRefl) => {
    const sym = context.getSymbolFromReflection(paramRefl);
    const decl = sym?.getDeclarations()?.[0];
    if (decl?.type) {
      preserveAstTypeNode(context, paramRefl, decl.type, Boolean(paramRefl.flags?.isOptional));
    }
  });

  app.converter.on(Converter.EVENT_CREATE_SIGNATURE, (context, sig, decl) => {
    if (decl?.type) {
      preserveAstTypeNode(context, sig, decl.type, false);
    }
    if (Array.isArray(sig.parameters) && Array.isArray(decl?.parameters)) {
      for (let i = 0; i < sig.parameters.length; i++) {
        const paramRefl = sig.parameters[i];
        const paramDecl = decl.parameters[i];
        if (paramRefl && paramDecl?.type) {
          preserveAstTypeNode(
            context,
            paramRefl,
            paramDecl.type,
            Boolean(paramRefl.flags?.isOptional),
          );
        }
      }
    }
  });

  app.converter.on(Converter.EVENT_RESOLVE_END, (context) => {
    const toRemove = [];
    for (const refl of Object.values(context.project.reflections)) {
      if (isInternalBrandProp(refl)) {
        toRemove.push(refl);
        continue;
      }
      stripNodeModulesSources(refl);
      cleanTaggedErrorExtends(refl);
      maskSeeTags(refl);

      if (isEffectFactoryRef(refl.inheritedFrom)) {
        refl.inheritedFrom = undefined;
      }
      if (isEffectFactoryRef(refl.overwrites)) {
        refl.overwrites = undefined;
      }
      if (Array.isArray(refl.signatures)) {
        for (const sig of refl.signatures) {
          stripNodeModulesSources(sig);
          maskSeeTags(sig);
          if (isEffectFactoryRef(sig.inheritedFrom)) {
            sig.inheritedFrom = undefined;
          }
          if (isEffectFactoryRef(sig.overwrites)) {
            sig.overwrites = undefined;
          }
        }
      }
      if (refl.getSignature) {
        stripNodeModulesSources(refl.getSignature);
        maskSeeTags(refl.getSignature);
        if (isEffectFactoryRef(refl.getSignature.inheritedFrom)) {
          refl.getSignature.inheritedFrom = undefined;
        }
        if (isEffectFactoryRef(refl.getSignature.overwrites)) {
          refl.getSignature.overwrites = undefined;
        }
      }
      if (refl.setSignature) {
        stripNodeModulesSources(refl.setSignature);
        maskSeeTags(refl.setSignature);
        if (isEffectFactoryRef(refl.setSignature.inheritedFrom)) {
          refl.setSignature.inheritedFrom = undefined;
        }
        if (isEffectFactoryRef(refl.setSignature.overwrites)) {
          refl.setSignature.overwrites = undefined;
        }
      }
    }
    for (const refl of toRemove) {
      context.project.removeReflection(refl);
    }
  });
}
