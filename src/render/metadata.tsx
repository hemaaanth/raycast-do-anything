import { Color, Detail, Image, List } from "@raycast/api";
import { displayValue, tagColor, scheduleText, valueText } from "./format";
import { isBillingLine } from "./markdown";
import { displayText, link, nodes } from "./values";
import { rowIcon, tint } from "./visual";

type Label = { kind: "label"; title: string; text: string; icon?: ReturnType<typeof rowIcon> };
type Row =
  | Label
  | { kind: "divider" }
  | { kind: "link"; title: string; text: string; target: string }
  | { kind: "tags"; title: string; tags: { text: string; color: ReturnType<typeof tint> }[] };

export function metadataRows(value: unknown, heading = "") {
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
      const text = displayText(scheduleText(valueText(props.value), heading));
      if (!text || isBillingLine(title + " " + text)) continue;
      row = { kind: "label", title, text, icon: rowIcon(props.icon) };
    } else continue;
    if (divider) rows.push({ kind: "divider" });
    divider = false;
    rows.push(row);
  }
  return rows;
}

// The app overlays its action bar at the bottom of both metadata panes.
// Bound each group and reserve the last separator for scrolling clearance.
function sidebar(rows: Row[]): Row[] {
  const fields = rows.filter((row) => row.kind === "label").slice(0, 6);
  const groups = rows.filter((row) => row.kind === "tags");
  const links = rows.filter((row) => row.kind === "link").slice(0, 3);
  const compact: Row[] = [];
  for (const row of rows) {
    if (row.kind === "label" && fields.includes(row)) {
      compact.push(row);
    } else if (
      row.kind === "divider" &&
      compact.length &&
      !groups.length &&
      !links.length &&
      compact.at(-1)?.kind !== "divider"
    ) {
      compact.push(row);
    }
  }
  if (compact.at(-1)?.kind === "divider") compact.pop();
  if (groups.length) {
    if (compact.length && rows.some((row) => row.kind === "divider") && !links.length)
      compact.push({ kind: "divider" });
    const tags = groups.flatMap((group) => group.tags).slice(0, 6);
    compact.push({ kind: "tags", title: groups.length === 1 ? groups[0].title : "Tags", tags });
  }
  if (links.length && compact.length) compact.push({ kind: "divider" });
  compact.push(...links);
  if (links.length || fields.length === 6 || groups.some((group) => group.tags.length >= 6))
    compact.push({ kind: "divider" });
  return compact;
}

export function metadata(rows: Row[], overflow?: string[], company?: { title: string; logo: string }) {
  const Meta = overflow ? List.Item.Detail.Metadata : Detail.Metadata;
  const shown = new Set(
    rows.flatMap((row) =>
      row.kind === "tags" ? row.tags.map((tag) => tag.text) : row.kind === "divider" ? [] : [row.text],
    ),
  );
  const extra: Label[] = (overflow ?? [])
    .filter((fact) => !shown.has(fact))
    .map((fact, i) => ({ kind: "label", title: i === 0 ? "Details" : "", text: fact }));
  const visible = sidebar([...rows, ...extra]);
  if (company && link(company.logo))
    visible.unshift({
      kind: "label",
      title: "Company",
      text: company.title,
      icon: { source: company.logo, mask: Image.Mask.RoundedRectangle, tintColor: Color.PrimaryText },
    });
  if (!visible.length) return;
  return (
    <Meta>
      {visible.map((row, index) => {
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
    </Meta>
  );
}
