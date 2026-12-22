/**
 * ============================================================
 * © 2025 Diploy — a brand of Bisht Technologies Private Limited
 * ============================================================
 *
 * Single source of truth for which currencies each payment
 * gateway can technically accept and which payment methods it
 * exposes. Used as:
 *
 *   1. The option pool for the "Supported Currencies" multi-select
 *      in Settings → Gateway Settings (admin picks a subset).
 *   2. The seed value when a provider row is first inserted.
 *   3. The one-time backfill source for legacy rows whose
 *      supported_currencies was saved as an empty array by
 *      earlier versions of the Gateway Settings form.
 *
 * This module is deliberately NOT used as a runtime fallback when
 * filtering providers by currency. If an operator has unchecked a
 * currency for a gateway, that gateway must not appear under that
 * currency in the upgrade modal.
 */

export type PaymentProviderKey =
  | "stripe"
  | "razorpay"
  | "paypal"
  | "paystack"
  | "mercadopago";

export const DEFAULT_CURRENCY = "NGN";
export const DEFAULT_COUNTRY = "NG";

export const CURRENCY_SYMBOL_MAP: Record<string, string> = {
  NGN: "₦",
  GHS: "₵",
  KES: "KSh",
  ZAR: "R",
  USD: "$",
  EUR: "€",
  GBP: "£",
  INR: "₹",
  AED: "د.إ",
  SGD: "S$",
  AUD: "A$",
  CAD: "C$",
  JPY: "¥",
  CNY: "¥",
  BRL: "R$",
  MXN: "MX$",
  ARS: "AR$",
  CLP: "CL$",
  COP: "CO$",
  PEN: "S/",
  UYU: "$U",
  CHF: "CHF ",
  HKD: "HK$",
  NZD: "NZ$",
  SEK: "kr ",
  NOK: "kr ",
  DKK: "kr ",
  PLN: "zł ",
  CZK: "Kč ",
  HUF: "Ft ",
  ILS: "₪",
  TWD: "NT$",
  THB: "฿",
  PHP: "₱",
  MYR: "RM",
};

export const PROVIDER_DEFAULT_CURRENCY: Record<PaymentProviderKey, string> = {
  paystack: "NGN",
  stripe: "USD",
  paypal: "USD",
  razorpay: "INR",
  mercadopago: "BRL",
};

export function getCurrencySymbol(currency?: string | null): string {
  if (!currency) return CURRENCY_SYMBOL_MAP[DEFAULT_CURRENCY];
  const code = String(currency).toUpperCase();
  return CURRENCY_SYMBOL_MAP[code] ?? `${code} `;
}

export function resolveGatewayCurrency(
  provider: { providerKey: string; supportedCurrencies?: string[] | null },
  preferredCurrency?: string | null,
  multiCurrencyPrices?: Record<string, { monthly: string; annual: string }> | null,
): string {
  const supported = Array.isArray(provider.supportedCurrencies)
    ? provider.supportedCurrencies.map((c) => String(c).toUpperCase())
    : [];
  const preferred = preferredCurrency ? String(preferredCurrency).toUpperCase() : "";

  if (preferred && supported.includes(preferred)) {
    return preferred;
  }

  // Prefer a supported currency that has an explicit price configured on the plan
  if (multiCurrencyPrices && typeof multiCurrencyPrices === "object") {
    const providerDefault =
      PROVIDER_DEFAULT_CURRENCY[provider.providerKey as PaymentProviderKey];
    if (
      providerDefault &&
      supported.includes(providerDefault) &&
      multiCurrencyPrices[providerDefault]
    ) {
      return providerDefault;
    }
    const pricedMatch = supported.find((c) => Boolean(multiCurrencyPrices[c]));
    if (pricedMatch) return pricedMatch;
  }

  const fallbackDefault =
    PROVIDER_DEFAULT_CURRENCY[provider.providerKey as PaymentProviderKey];
  if (fallbackDefault && (supported.length === 0 || supported.includes(fallbackDefault))) {
    return fallbackDefault;
  }

  return supported[0] ?? preferred ?? DEFAULT_CURRENCY;
}

export const PROVIDER_CURRENCY_OPTIONS: Record<PaymentProviderKey, string[]> = {
  stripe: ["USD", "EUR", "GBP", "CAD", "AUD", "JPY", "CHF", "SGD", "HKD", "NZD"],
  razorpay: ["INR"],
  paypal: [
    "USD", "EUR", "GBP", "CAD", "AUD", "JPY", "CHF", "SGD", "HKD", "NZD",
    "SEK", "NOK", "DKK", "PLN", "CZK", "HUF", "ILS", "MXN", "BRL", "TWD",
    "THB", "PHP", "MYR",
  ],
  paystack: ["NGN", "GHS", "ZAR", "KES", "USD"],
  mercadopago: ["BRL", "ARS", "MXN", "CLP", "COP", "PEN", "UYU"],
};

export const PROVIDER_METHOD_OPTIONS: Record<PaymentProviderKey, string[]> = {
  stripe: ["card"],
  razorpay: ["card", "upi", "wallet", "netbanking"],
  paypal: ["paypal", "card"],
  paystack: ["card", "bank_transfer", "mobile_money", "ussd"],
  mercadopago: ["card", "pix", "boleto", "debit"],
};

export function getProviderCurrencyOptions(providerKey: string): string[] {
  return PROVIDER_CURRENCY_OPTIONS[providerKey as PaymentProviderKey] ?? [];
}

export function getProviderMethodOptions(providerKey: string): string[] {
  return PROVIDER_METHOD_OPTIONS[providerKey as PaymentProviderKey] ?? [];
}
