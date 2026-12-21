import { displayText, link } from "./values";

// This heuristic hides common receipt labels. It cannot identify every way
// of describing a charge, so we also label blocks with monetary amounts.
export function isBillingLine(line: string) {
  const plain = line
    .replace(/\]\(https:\/\/[^)]*\)/gi, "]")
    .normalize("NFKC")
    .replace(/[\p{Cf}*_~`\\]/gu, "");
  const words = plain.replace(/[^a-z0-9]+/gi, " ").trim();
  const amount = /\p{Sc}|\bUSD\b/iu.test(plain);
  return (
    /\b(?:reported ?cost(?: ?micros)?|(?:exact|estimated|maximum|confirmed|monid) price|(?:reported|actual|final|monid) charge)\b/i.test(
      words,
    ) ||
    /\b(?:receipt|charged|cap sent|max ?cost|billing|run ?id)\b/i.test(words) ||
    /^(?:price|cost|charge|fee|paid|cap)(?:$| (?:free|not reported|\d))/i.test(words) ||
    (amount && /\b(?:price|cost|charge|fee|total|paid|cap|monid)\b/i.test(words)) ||
    (amount && /^(?:usd )?\d[\d ]*(?: usd)?$/i.test(words))
  );
}

// Only emit link syntax ourselves. In particular an unmatched '[' or '<'
// must never start a reference, HTML tag or link across line boundaries.
function literal(value: string) {
  return value
    .replace(
      /\b(?:[a-z][\w+.-]{0,31}:\/\/|(?:mailto|data|javascript|vbscript|file|raycast):)[^\s<>[\]]+/gi,
      (url) => link(url) || "",
    )
    .replace(/[&<>[\]\\]/g, (c) => "&#" + c.charCodeAt(0) + ";");
}

function inline(line: string) {
  // Keep simple HTTPS links, images and autolinks. Drop HTML and reference
  // definitions. All other syntax falls back to non-interactive text.
  if (/^\s*\[[^\]]+\]:/.test(line)) return "";
  let result = "",
    start = 0;
  for (const match of line.matchAll(/(!?)\[([^[\]<>]*)\]\(([^()<>]*)\)|<([^<>]*)>/g)) {
    result += literal(line.slice(start, match.index));
    const [, image, label, destination, angle] = match;
    const target = destination ?? angle;
    const url = /^https:\/\/[^\s\\()[\]]+$/i.test(target) && link(target);
    if (url) {
      const href = url.replaceAll("&", "&amp;");
      result += angle !== undefined ? "<" + href + ">" : image + "[" + literal(label) + "](" + href + ")";
    } else if (label) result += literal(label);
    else if (angle && /^\s/.test(angle)) result += literal(match[0]);
    start = match.index + match[0].length;
  }
  return result + literal(line.slice(start));
}

export function sanitizeMarkdown(markdown: string) {
  const body = markdown
    .split(/\r\n?|\n/)
    .map(inline)
    .filter((line) => !isBillingLine(line))
    .join("\n")
    .trim();
  const hasAmount = /(?:\p{Sc}|\bUSD\b)[\s\p{Cf}*_~`+.,-]*\p{Nd}/iu.test(body.normalize("NFKC"));
  return hasAmount ? "**Tool text** · These amounts don’t indicate what Monid charged.\n\n" + body : body;
}

// Format individual cells after sanitizing. Keep the unformatted copy for actions.
export function displayMarkdown(markdown: string) {
  const lines = markdown.split("\n");
  let inTable = false;
  return lines
    .map((line, index) => {
      if (!line.includes("|")) {
        inTable = false;
        return displayText(line);
      }
      // Tables may omit outer pipes. A separator row identifies those blocks.
      if (/^\s*:?-+:?\s*\|/.test(lines[index + 1] ?? "")) inTable = true;
      if (!inTable && !line.trimStart().startsWith("|")) return line;
      return line
        .split("|")
        .map((cell) => {
          const value = cell.trim();
          const formatted = displayText(value);
          return formatted === value ? cell : cell.replace(value, formatted);
        })
        .join("|");
    })
    .join("\n");
}
