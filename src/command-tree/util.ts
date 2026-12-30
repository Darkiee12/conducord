export const MODAL_FIELD_LIMIT = 5;

export const truncateSurrogateSafe = (value: string, maxLen = 100): string => {
  if (value.length <= maxLen) {
    return value;
  }

  let end = maxLen;

  if (end > 0) {
    const code = value.charCodeAt(end - 1);

    if (code >= 0xd800 && code <= 0xdbff) {
      end -= 1;
    }
  }

  return value.slice(0, end);
};

export const modalPageCount = (paramCount: number): number =>
  Math.ceil(paramCount / MODAL_FIELD_LIMIT);

export const sliceModalPage = <T>(params: ReadonlyArray<T>, page: number): ReadonlyArray<T> =>
  params.slice(page * MODAL_FIELD_LIMIT, (page + 1) * MODAL_FIELD_LIMIT);
