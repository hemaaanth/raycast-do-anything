// "Ask About Selection": a no-view command. It reads the selected text while no Raycast window is open,
// then opens "Do Anything" with that text as optional context. This is the only file that calls
// getSelectedText(): in an open view the call can copy through the front app and hide the Raycast window.
import { LaunchType, getSelectedText, launchCommand } from "@raycast/api";
import { selectionContext } from "./ui/ask";

export default async function Command() {
  // Raycast throws when nothing is selected. Do Anything still opens and says "No text selected".
  const text = await getSelectedText().catch(() => undefined);
  await launchCommand({ name: "do-anything", type: LaunchType.UserInitiated, context: { ...selectionContext(text) } });
}
