const toDecimalParts = (value) => {
  const num = Number(value);
  if (!Number.isFinite(num) || num === 0) {
    return { digits: 0, scale: 0 };
  }

  const raw = num.toString();
  const normalized =
    raw.includes("e") || raw.includes("E")
      ? num.toFixed(12).replace(/\.?0+$/, "")
      : raw;

  const negative = normalized.startsWith("-");
  const unsigned = negative ? normalized.slice(1) : normalized;
  const [intPart = "0", fracPart = ""] = unsigned.split(".");
  const scale = fracPart.length;
  const digits = Number(`${intPart}${fracPart}`) * (negative ? -1 : 1);

  return { digits, scale };
};

const roundScaledInteger = (digits, scale, decimals = 2) => {
  if (!Number.isFinite(digits) || digits === 0) return 0;
  if (scale <= decimals) {
    return digits / 10 ** scale;
  }

  const factor = 10 ** decimals;
  const divisor = 10 ** (scale - decimals);
  const sign = digits < 0 ? -1 : 1;
  const absDigits = Math.abs(digits);
  const quotient = Math.floor(absDigits / divisor);
  const remainder = absDigits % divisor;
  const rounded = remainder * 2 >= divisor ? quotient + 1 : quotient;

  return (sign * rounded) / factor;
};

/**
 * Round a numeric currency value cleanly without binary floating-point drift.
 */
export const roundCurrencyAmount = (value, decimals = 2) => {
  const { digits, scale } = toDecimalParts(value);
  return roundScaledInteger(digits, scale, decimals);
};

/**
 * Parse currency-formatted strings or numbers into a finite JS number,
 * preventing comma/dot thousands-vs-decimal misparsing across EUR and other currencies.
 */
export const parseAmountByCurrency = (amount, currency) => {
  if (amount === null || amount === undefined || amount === "") return 0;
  if (typeof amount === "number") return Number.isFinite(amount) ? amount : 0;

  let s = amount.toString().trim().replace(/\u00A0/g, " ");
  if (s === "") return 0;

  const hasDot = s.includes(".");
  const hasComma = s.includes(",");

  if (hasDot && hasComma) {
    const lastDot = s.lastIndexOf(".");
    const lastComma = s.lastIndexOf(",");
    if (lastDot < lastComma) {
      // Dots are thousands, comma is decimal (e.g. 14.000,50)
      s = s.replace(/\./g, "").replace(",", ".");
    } else {
      // Commas are thousands, dot is decimal (e.g. 14,000.50)
      s = s.replace(/,/g, "");
    }
  } else if (hasComma) {
    const numericOnly = s.replace(/[^0-9,.-]/g, "");
    const commas = (numericOnly.match(/,/g) || []).length;
    if (commas > 1) {
      s = numericOnly.replace(/,/g, "");
    } else if (/^-?[1-9]\d{0,2},\d{3}$/.test(numericOnly)) {
      // Single non-zero-led 3-digit grouping like 1,275 or 50,000 represents thousands
      s = numericOnly.replace(/,/g, "");
    } else {
      s = numericOnly.replace(",", ".");
    }
  } else if (hasDot) {
    const dots = (s.match(/\./g) || []).length;
    if (dots > 1) {
      s = s.replace(/\./g, "");
    }
  }

  const cleaned = s.replace(/[^0-9.-]/g, "");
  if (cleaned === "" || cleaned === "." || cleaned === "-" || cleaned === "-.") {
    const err = new Error("Invalid amount format for currency: " + currency);
    err.statusCode = 400;
    throw err;
  }

  const value = Number(cleaned);
  if (!Number.isFinite(value)) {
    const err = new Error("Invalid amount format for currency: " + currency);
    err.statusCode = 400;
    throw err;
  }

  return value;
};

/**
 * Compute normalized line items, subtotal, VAT, and grand total using scaled decimals.
 */
export const calculateLineItemsAndTotals = (
  lineItems = [],
  vatRate = 0,
  currency,
  { validatePositiveQty = false } = {}
) => {
  let subtotalCents = 0;

  const parsedItems = (Array.isArray(lineItems) ? lineItems : []).map((item) => {
    const rawRate = parseAmountByCurrency(item?.rate, currency);
    if (!Number.isFinite(rawRate) || rawRate < 0) {
      const err = new Error("Invalid unit rate");
      err.statusCode = 400;
      throw err;
    }

    const rate = roundCurrencyAmount(rawRate, 4);
    const qty = parseAmountByCurrency(item?.quantity, currency);

    if (!Number.isFinite(qty) || qty < 0 || (validatePositiveQty && qty <= 0)) {
      const err = new Error("Invalid quantity");
      err.statusCode = 400;
      throw err;
    }

    const qtyParts = toDecimalParts(qty);
    const rateParts = toDecimalParts(rate);
    const amount = roundScaledInteger(
      qtyParts.digits * rateParts.digits,
      qtyParts.scale + rateParts.scale,
      2
    );

    subtotalCents += Math.round(amount * 100);

    return {
      description: item?.description ?? "",
      quantity: qty,
      rate,
      amount,
    };
  });

  const subtotal = subtotalCents / 100;
  const safeVatRate = parseAmountByCurrency(vatRate ?? 0, currency);
  if (!Number.isFinite(safeVatRate) || safeVatRate < 0) {
    const err = new Error("Invalid VAT rate");
    err.statusCode = 400;
    throw err;
  }
  const subParts = toDecimalParts(subtotal);
  const vatParts = toDecimalParts(safeVatRate);

  const vatAmount = roundScaledInteger(
    subParts.digits * vatParts.digits,
    subParts.scale + vatParts.scale + 2,
    2
  );

  const totalAmount = (subtotalCents + Math.round(vatAmount * 100)) / 100;

  return {
    parsedItems,
    subtotal,
    vatRate: safeVatRate,
    vatAmount,
    totalAmount,
  };
};

export const normalizeNumericField = (value, decimals = 2) => {
  if (value === null || value === undefined || value === "") return 0;
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(parsed)) return 0;
  return roundCurrencyAmount(parsed, decimals);
};

export const normalizeStoredLineItems = (rawLineItems, currency) => {
  let parsed = [];
  if (Array.isArray(rawLineItems)) {
    parsed = rawLineItems;
  } else if (typeof rawLineItems === "string" && rawLineItems.trim()) {
    parsed = JSON.parse(rawLineItems);
  }

  return parsed.map((item) => {
    const qty = parseAmountByCurrency(item?.quantity ?? 0, currency);
    const rate = roundCurrencyAmount(parseAmountByCurrency(item?.rate ?? 0, currency), 4);
    const qtyParts = toDecimalParts(qty);
    const rateParts = toDecimalParts(rate);
    const computedAmount = roundScaledInteger(
      qtyParts.digits * rateParts.digits,
      qtyParts.scale + rateParts.scale,
      2
    );

    return {
      ...item,
      quantity: qty,
      rate,
      amount:
        item?.amount !== undefined && item?.amount !== null && item?.amount !== ""
          ? roundCurrencyAmount(parseAmountByCurrency(item.amount, currency), 2)
          : computedAmount,
    };
  });
};
