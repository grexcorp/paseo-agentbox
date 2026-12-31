import { copyText, useToast } from "@getpaseo/plugin/client/ui";

/** Copies a text and says in a toast that it did (`copied`, then `done`) or could not (`notCopied`). */
export function useCopy(): (text: string, copied: string, notCopied: string, done?: () => void) => void {
  const toast = useToast();
  return (text, copied, notCopied, done) =>
    void copyText(text).then(
      () => (toast.show(copied), done?.()),
      () => toast.error(notCopied),
    );
}
