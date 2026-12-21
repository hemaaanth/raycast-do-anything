import { Detail, Form, Grid, Icon, List } from "@raycast/api";
import type { ElementNode } from "@openuidev/lang-core";
import { displayText, element, link, nodes, text } from "./values";
import { displayMarkdown, isBillingLine, paneMarkdown, sanitizeMarkdown } from "./markdown";
import { panel, fieldPath, type ScreenProps } from "./actions";

function metadataLabels(value: unknown) {
  return nodes(value)
    .filter((i) => i.typeName === "Meta" && !isBillingLine(text(i.props.title) + " " + text(i.props.value)))
    .map(({ props }) => ({ title: displayText(props.title), text: displayText(props.value) || "—" }));
}

function metadata(labels: ReturnType<typeof metadataLabels>, overflow?: string[]) {
  const Meta = overflow ? List.Item.Detail.Metadata : Detail.Metadata;
  // Row accessories are plain text. Preserve fares and totals here, separate
  // from the model's Markdown and from the app's own receipt labels.
  const shown = new Set(labels.map((label) => label.text));
  const extra = overflow?.filter((fact) => !shown.has(fact)) ?? [];
  extra.forEach((fact, i) => labels.push({ title: i === 0 ? "Details" : "", text: fact }));
  if (labels.length)
    return (
      <Meta>
        {labels.map((label, i) => (
          <Meta.Label key={i} {...label} />
        ))}
      </Meta>
    );
}

function field({ props: p }: ElementNode) {
  const id = text(p.id);
  const shared = { id, title: displayText(p.title) || id };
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
  const title = (replay ? "Replay · " : "") + (displayText(p.title) || "Do Anything");
  const isLoading = !error && (props.isLoading ?? program.isLoading);
  const shared = { navigationTitle: title, isLoading };
  const actions = nodes(p.actions);
  const emptyTitle = error ? "Couldn’t load answer" : isLoading ? "Building answer…" : warnings[0] || "No results";
  const empty = { title: emptyTitle, description: error, actions: panel(props, actions) };
  if (error || !root)
    return (
      <List {...shared}>
        <List.EmptyView {...empty} />
      </List>
    );
  if (root.typeName === "Detail") {
    const markdown = sanitizeMarkdown(text(p.markdown));
    return (
      <Detail
        {...shared}
        markdown={displayMarkdown(markdown) || (isLoading ? "" : "No details available")}
        metadata={metadata(metadataLabels(p.metadata))}
        actions={panel(props, actions, markdown ? { type: "copy", text: markdown } : undefined)}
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
  const items = nodes(p.items);
  const isGrid = root.typeName === "Grid";
  const showDetail = items.some((i) =>
    (i.typeName === "Section" ? nodes(i.props.items) : [i]).some((row) => element(row.props.detail)),
  );
  function row({ typeName, props: p }: ElementNode, index: number) {
    const rawTitle = text(p.title) || "Untitled";
    const title = displayText(rawTitle);
    const subtitle = displayText(p.subtitle) || undefined;
    const detail = element(p.detail) ? p.detail.props : undefined;
    const local = [...nodes(p.actions), ...nodes(detail?.actions), ...actions];
    if (isGrid) {
      const url = link(p.url);
      return (
        <Grid.Item
          key={index}
          title={title}
          subtitle={subtitle}
          content={url || Icon.Image}
          actions={panel(props, local, url ? { type: "open_url", url } : undefined)}
        />
      );
    }
    const icon = text(p.icon);
    const facts = Array.isArray(p.accessories) ? p.accessories.map(displayText).filter(Boolean) : [];
    const visible = showDetail ? facts.filter((fact) => /^.{1,12}$/.test(fact)).slice(0, 1) : facts.slice(0, 3);
    let pane;
    if (showDetail) {
      const body = text(detail?.markdown) || subtitle || title;
      const summary = subtitle && subtitle !== body && !facts.includes(subtitle) ? subtitle : "";
      const labels = metadataLabels(detail?.metadata);
      const markdown = paneMarkdown([body, summary].filter(Boolean).join("\n\n"), labels);
      const overflow = [...new Set(facts)].filter((fact) => !visible.includes(fact) && fact !== markdown);
      pane = <List.Item.Detail markdown={markdown || "No details available"} metadata={metadata(labels, overflow)} />;
    }
    return (
      <List.Item
        key={index}
        title={typeName === "Item" ? title : "Unsupported item · " + title}
        subtitle={showDetail ? undefined : subtitle}
        icon={Object.hasOwn(Icon, icon) ? Icon[icon as keyof typeof Icon] : link(icon)}
        accessories={visible.map((text) => ({ text }))}
        actions={panel(props, local, { type: "copy", text: rawTitle })}
        detail={pane}
      />
    );
  }
  const children = items.map((node, i) => {
    if (node.typeName !== "Section") return row(node, i);
    const Section = isGrid ? Grid.Section : List.Section;
    return (
      <Section key={i} title={displayText(node.props.title)}>
        {nodes(node.props.items).map(row)}
      </Section>
    );
  });
  if (isGrid)
    return (
      <Grid {...shared}>
        <Grid.EmptyView {...empty} />
        {children}
      </Grid>
    );
  return (
    <List {...shared} isShowingDetail={showDetail}>
      <List.EmptyView {...empty} />
      {children}
      {!isLoading &&
        warnings.map((warning, i) => (
          <List.Item key={"warning" + i} title={warning} icon={Icon.ExclamationMark} actions={empty.actions} />
        ))}
    </List>
  );
}
