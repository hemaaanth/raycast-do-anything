// Pure helpers for the Follow-Up screen: suggested questions, their icons, and the turns of this session.
import type { ElementNode } from "@openuidev/lang-core";
import type { Message } from "../agent/types";
import { programFollowUps } from "./answer";
import { escapeMarkdown } from "./wording";

/** Raycast Icon and Color names. The view looks them up, so this file stays free of @raycast/api. */
export interface Look {
  icon: string;
  tint: string;
}

export interface Suggestion extends Look {
  id: string;
  text: string;
}

export interface Turn {
  id: string;
  /** The request as the user typed it. */
  request: string;
  /** The answer's screen title. Only the current answer has one; older answers are not evaluated again. */
  title?: string;
  current: boolean;
}

const looks: [RegExp, Look][] = [
  [/\b(e-?mail|mail|inbox)\b/i, { icon: "Envelope", tint: "Blue" }],
  [/\b(text|sms|message)\b/i, { icon: "Message", tint: "Green" }],
  [/\b(call|phone|ring)\b/i, { icon: "Phone", tint: "Green" }],
  [/\b(news|headlines?|articles?|press)\b/i, { icon: "Globe", tint: "Orange" }],
  [/\b(fund\w*|rais\w*|price\w*|costs?|valuation|revenue|money|fares?)\b/i, { icon: "Coins", tint: "Yellow" }],
  [/\b(compar\w*|versus|vs|competitors?|rivals?|alternatives?)\b/i, { icon: "BarChart", tint: "Purple" }],
  [/\b(founders?|ceo|team|people|who|hiring|employees?)\b/i, { icon: "TwoPeople", tint: "Magenta" }],
  [/\b(when|dates?|schedule|calendar|tomorrow|week|weekend)\b/i, { icon: "Calendar", tint: "Red" }],
  [/\b(flights?|trips?|travel)\b/i, { icon: "Airplane", tint: "Blue" }],
  [/\b(where|near\w*|map|location|directions)\b/i, { icon: "Map", tint: "Orange" }],
  [/\b(trends?|trending|charts?|growth|history)\b/i, { icon: "LineChart", tint: "Purple" }],
  [/\b(pin|widget)\b/i, { icon: "Pin", tint: "Red" }],
];

/** An icon that fits the question, from its words only. */
export function suggestionLook(text: string): Look {
  return looks.find(([pattern]) => pattern.test(text))?.[1] ?? { icon: "Stars", tint: "Purple" };
}

/** A follow-up the app can do for any answer: email it to the owner. The send still goes through Confirm. */
export const emailFollowUp = "Email me this answer";

/** At most this many Suggested rows. A FollowUp inside @Each can add one per item. */
export const maxSuggestions = 5;

/**
 * The Suggested rows: the first FollowUp(...) actions the model wrote into this answer.
 * The app adds its email row only when the owner email is set and the model did not already offer an email.
 */
export function followUpSuggestions(root: ElementNode | null, ownerEmail?: string): Suggestion[] {
  const all = programFollowUps(root);
  const mail = looks[0][0];
  const addEmail = !!ownerEmail?.trim() && !all.some((text) => mail.test(text));
  const texts = all.slice(0, addEmail ? maxSuggestions - 1 : maxSuggestions);
  if (addEmail) texts.push(emailFollowUp);
  return texts.map((text, index) => ({ id: `suggestion-${index}`, text, ...suggestionLook(text) }));
}

/** Typing narrows the suggestions to those that hold every typed word. */
export function filterSuggestions(list: Suggestion[], query: string): Suggestion[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return list.filter(({ text }) => words.every((word) => text.toLowerCase().includes(word)));
}

/** Messages the app adds itself (screen data for the model) start like this. They are not turns. */
function isObservation(message: Message) {
  return message.content.trimStart().startsWith('{"untrusted_data"');
}

/** Every turn of this session, oldest first, the current answer last. */
export function threadTurns(history: Message[] | undefined, request: string, title: string): Turn[] {
  const older = (history ?? [])
    .filter((message) => message.role === "user" && !isObservation(message) && message.content.trim())
    .map((message, index) => ({ id: `turn-${index}`, request: message.content.trim(), current: false }));
  const screenTitle = title.trim() && title.trim() !== request.trim() ? title.trim() : undefined;
  return [...older, { id: "turn-current", request: request.trim(), title: screenTitle, current: true }];
}

/** The detail pane for a turn. Older turns show only what the history holds: the question. */
export function turnMarkdown(turn: Turn, currentMarkdown: string): string {
  if (turn.current) return currentMarkdown.trim() || `# ${escapeMarkdown(turn.title ?? turn.request)}`;
  return `# ${escapeMarkdown(turn.request)}\n\nAsked earlier in this session.`;
}
