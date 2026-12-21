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
    .trimEnd();
  const hasAmount = /(?:\p{Sc}|\bUSD\b)[\s\p{Cf}*_~`+.,-]*\p{Nd}/iu.test(body.normalize("NFKC"));
  return hasAmount ? "**Tool text** · These amounts don’t indicate what Monid charged.\n\n" + body : body;
}

// Format contiguous prose together so inline code may span multiple lines.
export function displayMarkdown(markdown: string) {
  const lines = markdown.split("\n");
  const result: string[] = [];
  let fence = "";
  let start = 0;
  for (const [index, line] of lines.entries()) {
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (!fence && !marker && !/^(?: {4}|\t)/.test(line)) continue;
    if (start < index) result.push(displayText(lines.slice(start, index).join("\n")));
    if (!fence) fence = marker ?? "";
    else if (marker?.startsWith(fence) && line.trim() === marker) fence = "";
    result.push(line);
    start = index + 1;
  }
  if (start < lines.length) result.push(displayText(lines.slice(start).join("\n")));
  return result.join("\n");
}

// Match whole words and signed numbers. Keep units and other symbols significant.
function tokens(value: string) {
  return value.toLowerCase().match(/[+−-]?(?:\p{N}+(?:[.,:]\p{N}+)*|[.,]\p{N}+)|[\p{L}\p{M}]+|[^\s*.,:]/gu) ?? [];
}

export function paneMarkdown(body: string, labels: { title: string; text: string }[]) {
  const markdown = displayMarkdown(sanitizeMarkdown(body));
  // Leave code, tables and blocks with a monetary notice intact.
  if (!labels.length || /[`|\p{Sc}]|~~~|\bUSD\b|^(?: {4}|\t)/imu.test(markdown)) return markdown;
  const lines = markdown.split("\n");
  const headline = lines.findIndex((line) => line.trim());
  const facts = labels.map(({ title, text }) => new Set(tokens(title + " " + text)));
  return lines
    .filter((line, index) => {
      if (index <= headline || !line.trim()) return true;
      // Match each phrase against one field so a high cannot stand in for a low.
      return line
        .replace(/^\s*[-*•] +/, "")
        .split(/,\s+| · /)
        .some((phrase) => {
          const words = tokens(phrase);
          return !words.length || !facts.some((fact) => words.every((word) => fact.has(word)));
        });
    })
    .join("\n")
    .trimEnd();
}
