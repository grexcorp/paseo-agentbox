import { copyText, useToast } from "@getpaseo/plugin/client/ui";

/** Copies a text and says in a toast that it did (`copied`) or could not (`notCopied`). */
export function useCopy(): (text: string, copied: string, notCopied: string) => void {
  const toast = useToast();
  return (text, copied, notCopied) =>
    void copyText(text).then(
      () => toast.show(copied),
      () => toast.error(notCopied),
    );
}
