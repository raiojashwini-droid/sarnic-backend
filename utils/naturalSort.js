const textCollator = new Intl.Collator(undefined, {
  sensitivity: "base",
});

const tieBreakerCollator = new Intl.Collator(undefined, {
  sensitivity: "variant",
});

const PLAIN_NUMBER_REGEX = /^[+-]?(?:\d+\.?\d*|\.\d+)$/;
const GROUPED_NUMBER_REGEX = /^[+-]?\d{1,3}(?:,\d{3})+(?:\.\d+)?$/;
const TOKEN_SPLIT_REGEX = /\d+|\D+/g;

const isEmptyValue = (value) =>
  value === null ||
  value === undefined ||
  (typeof value === "number" && Number.isNaN(value)) ||
  (typeof value === "string" && value.trim() === "");

const normalizeValue = (value) => {
  if (isEmptyValue(value)) return "";
  return String(value).trim();
};

const stripLeadingZeros = (digits) => digits.replace(/^0+(?=\d)/, "");

const parseNumericValue = (value) => {
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value !== "string") return null;

  const trimmed = value.trim();
  if (!trimmed) return null;

  if (PLAIN_NUMBER_REGEX.test(trimmed)) {
    const unsigned = trimmed.replace(/^[+-]/, "");
    if (!unsigned.includes(".") && unsigned.length > 15 && !trimmed.startsWith("-")) {
      return null;
    }
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }

  if (GROUPED_NUMBER_REGEX.test(trimmed)) {
    const normalized = trimmed.replace(/,/g, "");
    const unsigned = normalized.replace(/^[+-]/, "");
    if (!unsigned.includes(".") && unsigned.length > 15 && !normalized.startsWith("-")) {
      return null;
    }
    const parsed = Number(normalized);
    return Number.isFinite(parsed) ? parsed : null;
  }

  return null;
};

const tokenizeNatural = (value, normalizedStr) => {
  const numericValue = parseNumericValue(value);
  if (numericValue !== null) {
    return [{ isNum: true, num: numericValue, digits: null }];
  }

  const chunks = normalizedStr.match(TOKEN_SPLIT_REGEX) || [];
  return chunks.map((chunk) => {
    const firstChar = chunk.charCodeAt(0);
    if (firstChar >= 48 && firstChar <= 57) {
      return {
        isNum: true,
        num: null,
        digits: stripLeadingZeros(chunk),
      };
    }
    return { isNum: false, text: chunk };
  });
};

const compareNumericTokens = (tokenA, tokenB) => {
  if (tokenA.digits !== null && tokenB.digits !== null) {
    if (tokenA.digits.length !== tokenB.digits.length) {
      return tokenA.digits.length - tokenB.digits.length;
    }
    if (tokenA.digits !== tokenB.digits) {
      return tokenA.digits < tokenB.digits ? -1 : 1;
    }
    return 0;
  }

  const numA = tokenA.num ?? Number(tokenA.digits);
  const numB = tokenB.num ?? Number(tokenB.digits);
  if (numA === numB) return 0;
  return numA < numB ? -1 : 1;
};

/**
 * Case-insensitive natural alphanumeric comparator with safe empty/null handling
 * and numeric comparison for numbers and embedded numeric segments (e.g. AAW2 < AAW10).
 */
export const compareNatural = (a = "", b = "") => {
  const emptyA = isEmptyValue(a);
  const emptyB = isEmptyValue(b);
  if (emptyA && emptyB) return 0;
  if (emptyA) return -1;
  if (emptyB) return 1;

  if (
    typeof a === "number" &&
    typeof b === "number" &&
    (!Number.isFinite(a) || !Number.isFinite(b))
  ) {
    if (a === b) return 0;
    return a < b ? -1 : 1;
  }

  const strA = normalizeValue(a);
  const strB = normalizeValue(b);

  if (strA === strB) return 0;

  const tokensA = tokenizeNatural(a, strA);
  const tokensB = tokenizeNatural(b, strB);
  const minLen = Math.min(tokensA.length, tokensB.length);

  for (let i = 0; i < minLen; i += 1) {
    const tokA = tokensA[i];
    const tokB = tokensB[i];

    if (tokA.isNum && tokB.isNum) {
      const numCmp = compareNumericTokens(tokA, tokB);
      if (numCmp !== 0) return numCmp;
      continue;
    }

    if (tokA.isNum !== tokB.isNum) {
      return tokA.isNum ? -1 : 1;
    }

    const textCmp = textCollator.compare(tokA.text, tokB.text);
    if (textCmp !== 0) return textCmp;
  }

  if (tokensA.length !== tokensB.length) {
    return tokensA.length - tokensB.length;
  }

  const tieCmp = tieBreakerCollator.compare(strA, strB);
  if (tieCmp !== 0) return tieCmp;

  return strA < strB ? -1 : 1;
};

/**
 * Direction-aware natural comparator for ascending ("asc") and descending ("desc") sorting.
 */
export const compareByDirection = (a, b, direction = "asc") => {
  const result = compareNatural(a, b);
  return direction === "asc" ? result : -result;
};

/**
 * Return a shallow-copied array sorted naturally by a field selector or property key.
 */
export const sortByNaturalField = (items = [], fieldOrGetter, direction = "asc") => {
  const getField =
    typeof fieldOrGetter === "function"
      ? fieldOrGetter
      : (item) => item?.[fieldOrGetter];
  return [...items].sort((a, b) =>
    compareByDirection(getField(a), getField(b), direction)
  );
};
