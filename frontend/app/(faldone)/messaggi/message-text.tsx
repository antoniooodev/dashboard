import { useWorkspace } from "../workspace";
import type { Message } from "./chat";

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** Punctuation after an address belongs to the sentence. */
const address = 'https?://[^\\s<>"]*[^\\s<>"\'.,;:!?()\\[\\]…»”]';

/** The words of a message, with its addresses and the people it names. */
export function MessageText({ message }: { message: Message }) {
  const { profile } = useWorkspace();
  const people = new Map(
    message.mentions?.map(({ id, name }) => ["@" + name, id]),
  );
  // The longest name first, so that "@Anna Maria" is not read as "@Anna".
  const names = [...people.keys()]
    .sort((first, second) => second.length - first.length)
    .map(escaped);
  return message.body
    .split(new RegExp("(" + [address, ...names].join("|") + ")", "u"))
    .map((part, index) => {
      const person = people.get(part);
      if (person)
        return (
          <span
            key={index}
            className="mention"
            data-me={person === profile.account_id || undefined}
          >
            {part}
          </span>
        );
      return index % 2 ? (
        <a key={index} href={part} target="_blank" rel="noopener noreferrer">
          {part}
        </a>
      ) : (
        part
      );
    });
}
