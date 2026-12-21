import { Detail, List } from "@raycast/api";
import { displayValue, tagColor } from "./format";
import { isBillingLine } from "./markdown";
import { link, nodes } from "./values";
import { rowIcon, tint } from "./visual";

type Label = { kind: "label"; title: string; text: string; icon?: ReturnType<typeof rowIcon> };
type Row =
  | Label
  | { kind: "divider" }
  | { kind: "link"; title: string; text: string; target: string }
  | { kind: "tags"; title: string; tags: { text: string; color: ReturnType<typeof tint> }[] };

export function metadataRows(value: unknown) {
  const rows: Row[] = [];
  let divider = false;
  for (const { typeName, props } of nodes(value)) {
    if (typeName === "Divider") {
      divider = rows.length > 0;
      continue;
    }
    const title = displayValue(props.title);
    if (!title || isBillingLine(title)) continue;
    let row: Row;
    if (typeName === "Tags") {
      const tags = nodes(props.items)
        .filter((i) => i.typeName === "Tag")
        .map(({ props }) => ({ text: displayValue(props.value), color: tint(tagColor(props)) }))
        .filter((tag) => tag.text && !isBillingLine(title + " " + tag.text));
      if (!tags.length) continue;
      row = { kind: "tags", title, tags };
    } else if (typeName === "Link") {
      const target = link(props.url);
      const text = displayValue(props.text);
      if (!target || !text || isBillingLine(title + " " + text)) continue;
      row = { kind: "link", title, text, target };
    } else if (typeName === "Meta") {
      const text = displayValue(props.value);
      if (!text || isBillingLine(title + " " + text)) continue;
      row = { kind: "label", title, text, icon: rowIcon(props.icon) };
    } else continue;
    if (divider) rows.push({ kind: "divider" });
    divider = false;
    rows.push(row);
  }
  return rows;
}

export function metadata(rows: Row[], overflow?: string[]) {
  const Meta = overflow ? List.Item.Detail.Metadata : Detail.Metadata;
  const shown = new Set(
    rows.flatMap((row) =>
      row.kind === "tags" ? row.tags.map((tag) => tag.text) : row.kind === "divider" ? [] : [row.text],
    ),
  );
  // Overflow is plain accessory text. Keep fares separate from receipt Markdown.
  const extra = overflow?.filter((fact) => !shown.has(fact)) ?? [];
  if (!rows.length && !extra.length) return;
  return (
    <Meta>
      {rows.map((row, index) => {
        switch (row.kind) {
          case "divider":
            return <Meta.Separator key={index} />;
          case "label":
            return <Meta.Label key={index} title={row.title} text={row.text} icon={row.icon} />;
          case "link":
            return <Meta.Link key={index} title={row.title} text={row.text} target={row.target} />;
          case "tags":
            return (
              <Meta.TagList key={index} title={row.title}>
                {row.tags.map((tag, i) => (
                  <Meta.TagList.Item key={i} {...tag} />
                ))}
              </Meta.TagList>
            );
        }
      })}
      {extra.map((fact, i) => (
        <Meta.Label key={fact} title={i === 0 ? "Details" : ""} text={fact} />
      ))}
    </Meta>
  );
}
