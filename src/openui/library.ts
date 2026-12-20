import { createLibrary, defineComponent, generateSystemPrompt } from "@openuidev/lang-core";
import { z } from "zod/v4";
import type { ToolDescriptor } from "../core/contracts";

const title = z.string();
const optional = z.string().optional();
const items = z.array(z.unknown());
const actions = items.optional();
const tile = z.unknown().optional();
const metadata = items.optional();

function component(name: string, description: string, props: z.ZodRawShape) {
  return defineComponent({ name, description, props: z.object(props), component: null });
}

export const library = createLibrary({
  components: [
    component("List", "Ranked results. Items are Item or Section.", { title, items, actions, tile }),
    component("Section", "Group related Item or Picture nodes.", { title, items }),
    component("Item", "List row. Use a Raycast icon name, short text accessories and an optional Detail.", {
      title,
      subtitle: optional,
      icon: optional,
      accessories: items.optional(),
      detail: z.unknown().optional(),
      actions,
    }),
    component("Detail", "One entity with optional Meta rows.", {
      title,
      markdown: z.string(),
      metadata,
      actions,
      tile,
    }),
    component("Meta", "One label and value.", { title, value: z.unknown() }),
    component("Grid", "Image results. Use Picture nodes.", { title, items, actions, tile }),
    component("Picture", "Remote image.", { title, url: z.string(), subtitle: optional, actions }),
    component("Form", "Collect missing input. Field ids become Run input keys on submit.", {
      title,
      fields: items,
      actions,
    }),
    component("Field", "Dropdown choices are strings.", {
      id: z.string(),
      title,
      kind: z.enum(["text", "dropdown", "checkbox", "date"]),
      choices: z.array(z.string()).optional(),
      initial: z.unknown().optional(),
    }),
    component("Open", "Open an HTTPS link.", { url: z.string() }),
    component("Copy", "Copy text.", { text: z.unknown() }),
    component("Run", "Request confirmation first.", { tool: z.string(), input: z.record(z.string(), z.unknown()) }),
    component("FollowUp", "Ask a related question.", { text: z.string() }),
    component("Pin", "Pin this answer.", {}),
    component("Tile", "Use Entry nodes. Status, Timer and Media use one entry.", {
      kind: z.enum(["Stats", "List", "Charts", "Gauges", "Status", "Timer", "Media"]),
      items,
    }),
    component(
      "Entry",
      "Value is a stat, subtitle, chart number array, gauge fraction (0–1), timer end (epoch ms), or media {position,observedAt,isPlaying,artist?,artwork?,duration?}. Supply a stable id for repeated titles.",
      {
        title,
        value: z.unknown().optional(),
        id: optional,
        url: optional,
      },
    ),
  ],
});
