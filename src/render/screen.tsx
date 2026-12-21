import { Color, Detail, Form, Grid, Icon, List } from "@raycast/api";
import type { ElementNode } from "@openuidev/lang-core";
import { displayText, element, link, nodes, text } from "./values";
import { displayMarkdown, paneMarkdown, detailContent, withBottomSpace } from "./markdown";
import { panel, fieldPath, type ScreenProps } from "./actions";
import { metadata, metadataRows } from "./metadata";
import { displayValue, valueText, rowText, scheduleText, splitTitle } from "./format";
import { accessory, rowIcon } from "./visual";

function field({ props: p }: ElementNode) {
  const id = text(p.id);
  const shared = { id, title: displayValue(p.title) || id };
  switch (p.kind) {
    case "dropdown": {
      const choices = Array.isArray(p.choices) ? [...new Set(p.choices.map(text).filter(Boolean))] : [];
      if (choices.length)
        return (
          <Form.Dropdown key={id} {...shared} defaultValue={text(p.initial) || undefined}>
            {choices.map((c) => (
              <Form.Dropdown.Item key={c} title={displayText(c)} value={c} />
            ))}
          </Form.Dropdown>
        );
      break;
    }
    case "checkbox":
      return <Form.Checkbox key={id} id={id} label={shared.title} defaultValue={p.initial === true} />;
    case "date": {
      const date = new Date(text(p.initial));
      return <Form.DatePicker key={id} {...shared} defaultValue={Number.isFinite(date.getTime()) ? date : undefined} />;
    }
  }
  return <Form.TextField key={id} {...shared} defaultValue={text(p.initial)} />;
}

export function OpenUIScreen(props: ScreenProps) {
  const { program, error } = props;
  const { root, replay, warnings } = program;
  const p = root?.props ?? {};
  const title = (replay ? "[Replay] " : "") + (displayValue(p.title) || "Do Anything");
  const isLoading = !error && (props.isLoading ?? program.isLoading);
  const shared = { navigationTitle: title, isLoading };
  const actions = nodes(p.actions);
  const emptyTitle = error ? "Couldn’t load answer" : isLoading ? "Building answer…" : warnings[0] || "No results";
  const empty = { title: emptyTitle, description: displayText(error) || undefined, actions: panel(props, actions) };
  if (error || !root)
    return (
      <List {...shared}>
        <List.EmptyView {...empty} />
      </List>
    );
  if (root.typeName === "Detail") {
    const { markdown, copy, links, logo, news } = detailContent(p);
    return (
      <Detail
        {...shared}
        navigationTitle={logo ? (replay ? "[Replay] Do Anything" : "Do Anything") : title}
        markdown={withBottomSpace(displayMarkdown(markdown), news) || (isLoading ? "" : "No details available")}
        metadata={metadata(
          metadataRows(p.metadata, title),
          undefined,
          logo ? { title: displayValue(p.title), logo } : undefined,
        )}
        actions={panel(props, actions, copy ? { type: "copy", text: copy } : undefined, links)}
      />
    );
  }
  if (root.typeName === "Form") {
    const ids = new Set<string>();
    const fields = nodes(p.fields).filter((f) => {
      const id = text(f.props.id);
      if (f.typeName !== "Field" || !fieldPath(id) || ids.has(id)) return false;
      ids.add(id);
      return true;
    });
    return (
      <Form {...shared} actions={panel(props, actions)}>
        {fields.length ? (
          fields.map(field)
        ) : (
          <Form.Description text={isLoading ? "Loading fields…" : "No input fields available"} />
        )}
      </Form>
    );
  }
  const heading = title;
  const items = nodes(p.items);
  const isGrid = root.typeName === "Grid";
  // Move facts shared by all rows to the group heading so the row can
  // highlight the differences. A single result keeps all its accessories.
  const groups = items.flatMap((node) => (node.typeName === "Section" ? nodes(node.props.items) : [node]));
  const rows = groups.filter((node) => node.typeName === "Item" && valueText(node.props.title));
  const showDetail = rows.some((row) => element(row.props.detail));
  const rowAccessories = new Map(
    rows.map(({ props }) => [
      props,
      Array.isArray(props.accessories) ? props.accessories.map(accessory).filter((a) => a !== undefined) : [],
    ]),
  );
  const common = new Set<string>();
  if (rows.length > 1) {
    const counts = new Map<string, number>();
    for (const facts of rowAccessories.values()) {
      for (const label of new Set(facts.map((f) => f.label))) counts.set(label, (counts.get(label) ?? 0) + 1);
    }
    for (const [label, count] of counts) if (count === rows.length) common.add(label);
  }
  const headingParts = valueText(p.title)
    .split(/ (?:·|\||—) /)
    .map((part) => displayText(part));
  const commonTitle = [...common]
    .filter((label) => !headingParts.includes(label) && !(label.includes("→") && heading.includes(label)))
    .join(", ");
  function row({ typeName, props: p }: ElementNode, index: number) {
    const rawTitle = valueText(p.title);
    if (!rawTitle && (typeName === "Item" || typeName === "Picture")) return null;
    const [name, detailText] = isGrid
      ? [rawTitle, valueText(p.subtitle)]
      : splitTitle(scheduleText(rawTitle, heading), valueText(p.subtitle));
    const primary = isGrid ? displayText(name) : rowText(name, heading);
    const secondary = isGrid ? displayText(detailText) : rowText(scheduleText(detailText ?? "", heading), heading);
    const title = primary || secondary || displayText(rawTitle);
    const subtitle = primary && secondary && secondary !== primary ? secondary : undefined;
    const rowSubtitle = showDetail && subtitle && subtitle.length > 12 ? undefined : subtitle;
    const detail = element(p.detail) ? p.detail.props : undefined;
    const local = [...nodes(p.actions), ...nodes(detail?.actions)];
    const meta = metadataRows(detail?.metadata, heading);
    const primaryUrl = isGrid ? link(p.url) : meta.find((row) => row.kind === "link")?.target;
    if (primaryUrl && !local.some((action) => action.typeName === "Open" && link(action.props.url))) {
      local.unshift({ type: "element", typeName: "Open", props: { url: primaryUrl }, partial: false });
    }
    local.push(...actions);
    if (isGrid) {
      const url = link(p.url);
      return (
        <Grid.Item
          key={index}
          title={title}
          subtitle={subtitle}
          content={url || rowIcon(p.icon) || { source: Icon.Image, tintColor: Color.Blue }}
          actions={panel(props, local, url ? { type: "open_url", url } : undefined)}
        />
      );
    }
    const accessories = (rowAccessories.get(p) ?? []).filter((a) => !common.has(a.label));
    const facts = accessories.map((a) => a.label);
    const visible = showDetail
      ? accessories.filter((a) => /^.{1,12}$/.test(a.label)).slice(0, 1)
      : accessories.slice(0, 3);
    let pane;
    if (showDetail) {
      const body = scheduleText(valueText(detail?.markdown), heading) || subtitle || title;
      const summary = !rowSubtitle && subtitle && subtitle !== body && !facts.includes(subtitle) ? subtitle : "";
      const labels = meta.filter((row) => row.kind === "label");
      const markdown = paneMarkdown([body, summary].filter(Boolean).join("\n\n"), labels);
      const overflow = [...new Set(facts)].filter(
        (fact) => !visible.some((a) => a.label === fact) && fact !== markdown,
      );
      pane = (
        <List.Item.Detail
          markdown={withBottomSpace(markdown) || "No details available"}
          metadata={metadata(meta, overflow)}
        />
      );
    }
    return (
      <List.Item
        key={index}
        title={typeName === "Item" ? title : "Unsupported item — " + title}
        subtitle={rowSubtitle}
        icon={rowIcon(p.icon)}
        accessories={visible.map((a) => a.props)}
        actions={panel(props, local, { type: "copy", text: rawTitle })}
        detail={pane}
      />
    );
  }
  const sections = items.some((node) => node.typeName === "Section");
  const children = items.map((node, i) => {
    if (node.typeName !== "Section") return row(node, i);
    const Section = isGrid ? Grid.Section : List.Section;
    const children = nodes(node.props.items).map(row).filter(Boolean);
    if (!children.length) return null;
    return (
      <Section
        key={i}
        title={displayValue(node.props.title)}
        subtitle={[displayValue(node.props.subtitle), commonTitle].filter(Boolean).join(", ") || undefined}
      >
        {children}
      </Section>
    );
  });
  if (isGrid) {
    const ratios: Grid.AspectRatio[] = ["1", "3/2", "2/3", "4/3", "3/4", "16/9", "9/16"];
    const ratio = ratios.find((r) => r === p.aspectRatio) ?? "4/3";
    const columns =
      typeof p.columns === "number" && Number.isInteger(p.columns) ? Math.min(8, Math.max(1, p.columns)) : 3;
    return (
      <Grid
        {...shared}
        columns={columns}
        fit={p.fit === "contain" ? Grid.Fit.Contain : Grid.Fit.Fill}
        aspectRatio={ratio}
      >
        <Grid.EmptyView {...empty} />
        {children}
      </Grid>
    );
  }
  return (
    <List {...shared} isShowingDetail={showDetail}>
      <List.EmptyView {...empty} />
      {commonTitle && !sections ? <List.Section title={commonTitle}>{children}</List.Section> : children}
      {!isLoading &&
        warnings.map((warning, i) => (
          <List.Item key={"warning" + i} title={warning} icon={Icon.ExclamationMark} actions={empty.actions} />
        ))}
    </List>
  );
}
