import { Option } from "effect";

export const RouteMetaKeyTypeId: unique symbol = Symbol.for("conducord/RouteMetaKey");

const RouteMetaKeyBindSymbol: unique symbol = Symbol.for("conducord/RouteMetaKey/bind");

const RouteMetaKeyReadSymbol: unique symbol = Symbol.for("conducord/RouteMetaKey/read");

export interface RouteMetaEntry {
  readonly id: symbol;
  readonly label: string;
  readonly value: unknown;
}

export interface RouteMetaKey<A> {
  readonly [RouteMetaKeyTypeId]: {
    readonly value?: (value: A) => A;
  };
  readonly id: symbol;
  readonly label: string;
  readonly [RouteMetaKeyBindSymbol]: (entry: RouteMetaEntry, value: A) => void;
  readonly [RouteMetaKeyReadSymbol]: (entry: RouteMetaEntry) => Option.Option<A>;
}

export type RouteMetaInput = ReadonlyArray<RouteMetaEntry>;

export type RouteMetaMap = ReadonlyMap<symbol, RouteMetaEntry>;

export const EMPTY_ROUTE_META: RouteMetaMap = new Map();

export const buildRouteMetaMap = (entries: RouteMetaInput | undefined): RouteMetaMap => {
  if (entries === undefined || entries.length === 0) {
    return EMPTY_ROUTE_META;
  }

  const map = new Map<symbol, RouteMetaEntry>();

  for (const entry of entries) {
    map.set(entry.id, entry);
  }

  return map;
};

export const mergeRouteMetaMaps = (...maps: ReadonlyArray<RouteMetaMap>): RouteMetaMap => {
  const nonEmpty = maps.filter((map) => map.size > 0);

  if (nonEmpty.length === 0) {
    return EMPTY_ROUTE_META;
  }

  const first = nonEmpty[0];

  if (nonEmpty.length === 1 && first !== undefined) {
    return first;
  }

  const merged = new Map<symbol, RouteMetaEntry>();

  for (const map of nonEmpty) {
    for (const [id, entry] of map) {
      merged.set(id, entry);
    }
  }

  return merged;
};

export const readRouteMeta = <A>(
  map: RouteMetaMap | undefined,
  key: RouteMetaKey<A>,
): Option.Option<A> => {
  if (map === undefined || map.size === 0) {
    return Option.none();
  }

  const entry = map.get(key.id);

  return entry === undefined ? Option.none() : key[RouteMetaKeyReadSymbol](entry);
};

export const RouteMeta = {
  key: <A>(label: string): RouteMetaKey<A> => {
    const id = Symbol(label);
    const store = new WeakMap<RouteMetaEntry, { readonly value: A }>();

    return {
      [RouteMetaKeyTypeId]: {},
      id,
      label,
      [RouteMetaKeyBindSymbol]: (entry, value) => {
        store.set(entry, { value });
      },
      [RouteMetaKeyReadSymbol]: (entry) => {
        const box = store.get(entry);

        return box === undefined ? Option.none() : Option.some(box.value);
      },
    };
  },

  entry: <A>(key: RouteMetaKey<A>, value: A): RouteMetaEntry => {
    const entry: RouteMetaEntry = {
      id: key.id,
      label: key.label,
      value,
    };

    key[RouteMetaKeyBindSymbol](entry, value);

    return entry;
  },
} as const;
