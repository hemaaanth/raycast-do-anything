import { displayValue, scalar } from "./format";
import { displayText, link, nodes } from "./values";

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
    (amount && /\b(?:price|cost|charge|fee|total(?! raised)|paid|cap|monid)\b/i.test(words)) ||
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

// Wide tables overflow the native pane. Preserve their cells as labeled lines.
function narrowTables(markdown: string) {
  const lines = markdown.split(/\r\n?|\n/);
  const cells = (line: string) =>
    line
      .trim()
      .replace(/^\||\|$/g, "")
      .split("|")
      .map((s) => s.trim());
  const result: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const headers = cells(lines[i]);
    if (
      headers.length < 4 ||
      !lines[i + 1]?.includes("|") ||
      !cells(lines[i + 1]).every((cell) => /^:?-+:?$/.test(cell))
    ) {
      result.push(lines[i]);
      continue;
    }
    i++;
    while (lines[i + 1]?.includes("|")) {
      const row = cells(lines[++i]);
      result.push(
        ...row.flatMap((value, index) => (value ? ["- **" + (headers[index] || "Value") + "** " + value] : [])),
        "",
      );
    }
  }
  return result.join("\n");
}

export function sanitizeMarkdown(markdown: string) {
  const body = narrowTables(markdown)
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
function phraseKey(value: string) {
  return (
    value.toLowerCase().match(/[+−-]?(?:\p{N}+(?:[.,:]\p{N}+)*|[.,]\p{N}+)|[\p{L}\p{M}]+|[^\s*.,:]/gu) ?? []
  ).join(" ");
}

export function paneMarkdown(body: string, labels: { title: string; text: string }[]) {
  const markdown = displayMarkdown(sanitizeMarkdown(prose(body)));
  // Leave code, tables and blocks with a monetary notice intact.
  if (!labels.length || /[`|\p{Sc}]|~~~|\bUSD\b|^(?: {4}|\t)/imu.test(markdown)) return markdown;
  const lines = markdown.split("\n");
  const headline = lines.findIndex((line) => line.trim());
  // Keep the whole measurement in order. A repeated reading can omit its unit.
  const facts = new Set<string>();
  for (const { title, text } of labels) {
    const reading = text.replace(/(?<=\d)\s*(?:°[CF]?|%|km\/h|m\/s|mph|mm|cm|km)$/iu, "");
    for (const value of [text, reading]) {
      facts.add(phraseKey(title + " " + value));
      facts.add(phraseKey(value));
    }
  }
  facts.delete("");
  return lines
    .filter((line, index) => {
      if (index <= headline || !line.trim()) return true;
      const content = line.replace(/^\s*[-*•] +/, "");
      if (facts.has(phraseKey(content))) return false;
      return content.split(/,\s+| · /).some((phrase) => !facts.has(phraseKey(phrase)));
    })
    .join("\n")
    .trimEnd();
}

function prose(raw: unknown) {
  const value = scalar(raw);
  const candidate = value.replace(/^```(?:json)?\s*|\s*```$/gi, "");
  if (/^[{[]/.test(candidate)) {
    try {
      const data = JSON.parse(candidate);
      const rows = Array.isArray(data) ? data : [data];
      return rows
        .slice(0, 12)
        .map((item) =>
          item && typeof item === "object"
            ? Object.entries(item)
                .flatMap(([key, v]) => (scalar(v) ? ["- **" + key.replaceAll("_", " ") + "** " + scalar(v)] : []))
                .join("\n")
            : scalar(item),
        )
        .join("\n\n");
    } catch {
      // Ordinary Markdown such as a link can also start with a bracket.
    }
  }
  return value;
}

function inlineText(value: unknown) {
  return displayValue(value)
    .replace(/[\r\n[\]<>]/g, " ")
    .trim();
}

export function detailMarkdown(props: Record<string, unknown>) {
  const sections: string[] = [];
  const logo = link(props.logo);
  const title = inlineText(props.title);
  if (title && (logo || Object.hasOwn(props, "logo") || props.news)) {
    let image = "";
    if (logo) {
      const url = new URL(logo);
      url.searchParams.set("raycast-width", "40");
      url.searchParams.set("raycast-height", "40");
      image = "![](" + url.href.replaceAll("(", "%28").replaceAll(")", "%29") + ") ";
    }
    sections.push("# " + image + title);
  }
  sections.push(prose(props.markdown));
  const news = nodes(props.news)
    .flatMap(({ typeName, props }) => {
      const url = link(props.url);
      const label = inlineText(props.text);
      if (typeName !== "Link" || !url || !label || isBillingLine(label)) return [];
      const source = inlineText(props.title);
      const target = new URL(url).href.replaceAll("(", "%28").replaceAll(")", "%29");
      return ["- [" + label + "](" + target + ")" + (source && label !== source ? " · " + source : "")];
    })
    .slice(0, 3);
  if (news.length) sections.push("## News\n\n" + news.join("\n"));
  return sanitizeMarkdown(sections.filter(Boolean).join("\n\n"));
}
