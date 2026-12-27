/**
 * Answers of this visit, kept in memory. A screen opens with what it showed
 * last, then updates it. Nothing is written to the device, and entering or
 * leaving an account loads the page again, which starts empty.
 */
interface Answer {
  data: unknown;
  read: number;
  change: number;
  order: number;
}
const answers = new Map<string, Answer>();
const coming = new Map<string, { change: number; answer: Promise<unknown> }>();
const limit = 300;
/** An answer read this recently is as good as a new one for a form. */
const recent = 10_000;
let change = 0;
let order = 0;

/** After a change, only screens may start from the earlier answers. */
export const noteChange = () => void change++;

/**
 * What this address answered last. Without `any` the answer must be recent, and
 * nothing may have changed since.
 */
export function recall(address: string, any: boolean) {
  const answer = answers.get(address);
  return any || (answer?.change === change && Date.now() - answer.read < recent)
    ? answer?.data
    : undefined;
}
export const forget = (address: string) => void answers.delete(address);

/** Keeps an answer, or what this window has just saved at the address. */
export function keep(
  address: string,
  data: unknown,
  begun = { change, order: ++order },
) {
  // A slow request must not replace what a later one brought.
  if ((answers.get(address)?.order ?? 0) >= begun.order) return;
  answers.delete(address);
  answers.set(address, { ...begun, data, read: Date.now() });
  if (answers.size > limit) answers.delete(answers.keys().next().value!);
}

/**
 * Reads an address and keeps its answer. A first reader shares a request that
 * began after the last change. A refresh asks `again`.
 */
export function read<T>(
  address: string,
  load: () => Promise<T>,
  again = false,
): Promise<T> {
  const shared = coming.get(address);
  if (!again && shared?.change === change) return shared.answer as Promise<T>;
  const begun = { change, order: ++order };
  const answer = load().then((data) => {
    keep(address, data, begun);
    return data;
  });
  const entry = { change, answer };
  coming.set(address, entry);
  const done = () => {
    if (coming.get(address) === entry) coming.delete(address);
  };
  answer.then(done, done);
  return answer;
}
