import { Color, Icon, Image, type List } from "@raycast/api";
import { displayValue, iconSpec, scalar, tagColor, type IconSpec } from "./format";
import { element, link } from "./values";

export function tint(value: unknown) {
  const name = scalar(value);
  if (name && Object.hasOwn(Color, name)) return Color[name as keyof typeof Color];
}

export function image(spec?: IconSpec): Image.ImageLike | undefined {
  if (!spec) return;
  const source = link(spec.name);
  if (source) return { source, mask: spec.mask === "Circle" ? Image.Mask.Circle : Image.Mask.RoundedRectangle };
  if (!Object.hasOwn(Icon, spec.name)) return;
  const icon = Icon[spec.name as keyof typeof Icon];
  const tintColor = tint(spec.color);
  return tintColor ? { source: icon, tintColor } : icon;
}

export function rowIcon(value: unknown) {
  return image(iconSpec(value));
}

export function accessory(value: unknown): { label: string; props: List.Item.Accessory } | undefined {
  const node = element(value) && ["Tag", "Accessory"].includes(value.typeName) ? value : undefined;
  const raw = node ? node.props.value : value;
  const label = displayValue(raw);
  if (!label) return;
  if (node?.typeName === "Tag") return { label, props: { tag: { value: label, color: tint(tagColor(node.props)) } } };
  const icon = rowIcon(node?.props.icon);
  if (node?.props.relative === true) {
    const date = new Date(scalar(raw));
    if (Number.isFinite(date.getTime())) return { label, props: { date, icon, tooltip: label } };
  }
  return { label, props: icon ? { text: label, icon } : { text: label } };
}
