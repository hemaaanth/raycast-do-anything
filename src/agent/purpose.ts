import { z } from "zod";

// Only Monid can describe billing. Keep useful labels even if a sibling's label is discarded.
const currency = `(?:${Intl.supportedValuesOf("currency").join("|")}|dollars?|cents?|euros?|pounds?|yen)`;
const amount = new RegExp(String.raw`\p{Sc}|\b${currency}[\s:.,+−-]*\p{N}|\p{N}\s*${currency}\b`, "iu");
const billing =
  /\b(?:free|costs?|prices?|priced|pricing|charges?|charged|charging|paid|unpaid|pay(?:ment)?s?|fees?|bills?|billed|billing|usd|dollars?|cents?)\b/i;

export const purpose = z.preprocess(
  (value) => {
    if (typeof value !== "string") return value;
    const plain = value.normalize("NFKC").replace(/[\p{Cf}*_~]/gu, "");
    return amount.test(plain) || billing.test(plain) || billing.test(value.replace(/_/g, " ")) ? undefined : value;
  },
  z
    .string()
    .trim()
    .min(1)
    .max(60)
    .regex(/^[^\p{Cc}\p{Cf}<>]+$/u)
    .optional(),
);
