import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useRpc } from "@getpaseo/plugin/client";
import type { Resources } from "../shared/resources";
import { resourcesRpc } from "../shared/rpc";
import { RESOURCES_KEY } from "./keys";
import { resourcesPace, withAnswer } from "./resources-view";

/**
 * What the host and the running boxes use, asked for as long as the screen is drawn and `seen`, and the answers of the
 * last minutes, which nobody else keeps (invariant B45). A window in the background asks for nothing.
 */
export function useResources(seen: boolean): { answers: readonly Resources[]; failed: boolean } {
  const getResources = useRpc(resourcesRpc);
  const [answers, setAnswers] = useState<readonly Resources[]>([]);
  const { data, isError } = useQuery({
    queryKey: RESOURCES_KEY,
    queryFn: () => getResources({}),
    enabled: seen,
    refetchInterval: resourcesPace(answers.length),
    refetchIntervalInBackground: false,
  });
  useEffect(() => {
    if (data !== undefined) setAnswers((held) => withAnswer(held, data));
  }, [data]);
  return { answers, failed: isError };
}
